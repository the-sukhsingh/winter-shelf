import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleExtension, extensionRequestSchema } from '../functions/extensions.js';
import { extensionDateProblem } from '../../shared/loan-rules.js';
import { alertCurrent, reminderSchedules } from '../../shared/notification-rules.js';
import { deliverReminder } from '../functions/reminders.js';
import type { StoredLoan } from '../functions/pickup.js';
const config = { loans: 'loans', books: 'books', campusId: 'campus', alerts: 'alerts' };
const loan: StoredLoan = { loanId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', copyId: 'copy', ownerId: 'owner', borrowerId: 'reader', ownerName: 'Owner', borrowerName: 'Reader', campusId: 'campus', titleSnapshot: 'Winter book', pickupLocation: 'Library', pickupDate: '2026-12-19', dueDate: '2026-12-20', status: 'BORROWED', createdAt: '2026-12-19T06:00:00Z' };
const request = { requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', expectedVersion: 0, requestedDueDate: '2026-12-23', reason: ' A few pages left. ' };
const book = { copyId: 'copy', ownerId: 'owner', campusId: 'campus', status: 'BORROWED', activeLoanId: loan.loanId, availableUntil: '2026-12-30' };
const pending: StoredLoan = { ...loan, extensionVersion: 1, extension: { requestId: request.requestId, fromDueDate: loan.dueDate, requestedDueDate: request.requestedDueDate, reason: 'A few pages left.', requestedAt: '2026-12-19T06:00:00Z', state: 'PENDING' } };
const decision = { requestId: request.requestId, expectedVersion: 1 };
const send = vi.fn(); const db = { send } as any;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-19T06:00:00Z')); send.mockReset().mockResolvedValueOnce({ Item: book }).mockResolvedValue({}); });
afterEach(() => vi.useRealTimers());
describe('loan extension permissions and dates', () => {
  it('validates strict fields, dates, reason length and optimistic versions', () => {
    for (const input of [{ ...request, ownerId: 'victim' }, { ...request, requestedDueDate: '2026-02-30' }, { ...request, reason: 'x'.repeat(301) }, { ...request, expectedVersion: -1 }]) expect(extensionRequestSchema.safeParse(input).success).toBe(false);
    expect(extensionRequestSchema.parse(request).reason).toBe('A few pages left.');
  });
  it('allows only borrowers to request and owners to decide', async () => {
    await expect(handleExtension('extension-request', loan, request, 'owner', db, config)).rejects.toMatchObject({ statusCode: 403 });
    await expect(handleExtension('extension-approve', pending, decision, 'reader', db, config)).rejects.toMatchObject({ statusCode: 403 });
    await expect(handleExtension('extension-decline', pending, decision, 'stranger', db, config)).rejects.toMatchObject({ statusCode: 404 });
    await expect(handleExtension('extension-request', { ...loan, campusId: 'other' }, request, 'reader', db, config)).rejects.toMatchObject({ statusCode: 404 }); expect(send).not.toHaveBeenCalled();
  });
  it.each(['REQUESTED', 'APPROVED', 'CANCELLED', 'RETURNED', 'DECLINED'] as const)('rejects a new extension when %s', async status => {
    await expect(handleExtension('extension-request', { ...loan, status }, request, 'reader', db, config)).rejects.toMatchObject({ statusCode: 409 }); expect(send).not.toHaveBeenCalled();
  });
  it('requires a later date within availability, including valid leap days and campus midnight', () => {
    expect(extensionDateProblem('2026-12-20', loan.dueDate, book.availableUntil)).toMatch(/later/);
    expect(extensionDateProblem('2026-12-31', loan.dueDate, book.availableUntil)).toMatch(/availability/);
    expect(extensionDateProblem('2026-12-18', '2026-12-17', book.availableUntil)).toMatch(/past/);
    expect(extensionDateProblem('2028-02-29', '2028-02-28', '2028-03-01', '2028-02-28')).toBeNull();
    expect(extensionDateProblem('2026-02-30', '2026-02-28', '2026-03-10')).toMatch(/valid/);
    vi.setSystemTime(new Date('2026-12-19T18:30:00Z'));
    expect(extensionDateProblem('2026-12-19', '2026-12-18', book.availableUntil)).toMatch(/past/);
  });
});
describe('transactional extension lifecycle', () => {
  it('preserves the deadline while atomically creating the pending request and owner alert', async () => {
    const result = await handleExtension('extension-request', loan, request, 'reader', db, config);
    expect(result.data.loan).toMatchObject({ dueDate: loan.dueDate, extensionVersion: 1, extension: { state: 'PENDING', reason: 'A few pages left.' } });
    const writes = send.mock.calls[1][0].input.TransactItems;
    expect(writes[0].Update.ConditionExpression).toContain('attribute_not_exists(extensionVersion)'); expect(writes[0].Update.UpdateExpression).not.toContain('dueDate =');
    expect(writes[1].ConditionCheck.ConditionExpression).toContain('activeLoanId = :loan'); expect(writes[1].ConditionCheck.ConditionExpression).toContain('availableUntil >= :newDue');
    expect(writes[2].Put.Item).toMatchObject({ userId: 'owner', kind: 'EXTENSION_REQUESTED', requestedDueDate: request.requestedDueDate, extensionVersion: 1 }); expect(writes[2].Put.Item).not.toHaveProperty('reason');
  });
  it('keeps one pending request and rejects stale decisions before any write', async () => {
    await expect(handleExtension('extension-request', pending, { ...request, requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', expectedVersion: 1 }, 'reader', db, config)).rejects.toThrow(/already awaiting/);
    await expect(handleExtension('extension-approve', pending, { ...decision, expectedVersion: 0 }, 'owner', db, config)).rejects.toThrow(/changed/);
    await expect(handleExtension('extension-decline', pending, { ...decision, requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }, 'owner', db, config)).rejects.toThrow(/no longer/); expect(send).not.toHaveBeenCalled();
  });
  it('approval atomically changes due date, preserves the original date and notifies borrower', async () => {
    const result = await handleExtension('extension-approve', pending, decision, 'owner', db, config);
    expect(result.data.loan).toMatchObject({ dueDate: request.requestedDueDate, originalDueDate: loan.dueDate, extensionVersion: 2, extension: { state: 'APPROVED', decidedBy: 'owner' } });
    const writes = send.mock.calls[1][0].input.TransactItems;
    expect(writes[0].Update.UpdateExpression).toContain('dueDate = :newDue'); expect(writes[0].Update.ConditionExpression).toContain('dueDate = :due'); expect(writes[0].Update.ConditionExpression).toContain('extensionVersion = :version');
    expect(writes[2].Put.Item).toMatchObject({ userId: 'reader', kind: 'EXTENSION_APPROVED', dueDate: request.requestedDueDate });
    expect(reminderSchedules(result.data.loan).every(job => job.input.expectedDueDate === request.requestedDueDate)).toBe(true);
  });
  it('decline leaves due date and reminder schedule unchanged and permits a later fresh request', async () => {
    const result = await handleExtension('extension-decline', pending, decision, 'owner', db, config);
    expect(result.data.loan.dueDate).toBe(loan.dueDate); expect(result.data.loan.extension?.state).toBe('DECLINED');
    expect(reminderSchedules(result.data.loan)).toEqual(reminderSchedules(loan));
    expect(send.mock.calls[1][0].input.TransactItems[2].Put.Item.kind).toBe('EXTENSION_DECLINED');
    send.mockReset().mockResolvedValueOnce({ Item: book }).mockResolvedValue({});
    expect((await handleExtension('extension-request', result.data.loan, { ...request, requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', expectedVersion: 2 }, 'reader', db, config)).data.loan.extension?.state).toBe('PENDING');
  });
  it('rejects a changed copy or a newly shortened availability window before approval', async () => {
    send.mockReset().mockResolvedValue({ Item: { ...book, activeLoanId: 'other' } });
    await expect(handleExtension('extension-approve', pending, decision, 'owner', db, config)).rejects.toMatchObject({ statusCode: 409 });
    send.mockReset().mockResolvedValue({ Item: { ...book, availableUntil: '2026-12-21' } });
    await expect(handleExtension('extension-approve', pending, decision, 'owner', db, config)).rejects.toThrow(/availability/); expect(send).toHaveBeenCalledTimes(1);
  });
  it('permits declining a request whose proposed date has passed', async () => {
    vi.setSystemTime(new Date('2026-12-25T06:00:00Z')); expect((await handleExtension('extension-decline', pending, decision, 'owner', db, config)).data.loan.dueDate).toBe(loan.dueDate);
  });
  it('replays successful actions without creating alerts or resetting their read state', async () => {
    await handleExtension('extension-request', pending, request, 'reader', db, config);
    await handleExtension('extension-approve', { ...pending, status: 'RETURNED', extensionVersion: 2, extension: { ...pending.extension!, state: 'APPROVED' } }, decision, 'owner', db, config);
    expect(send).not.toHaveBeenCalled();
    await expect(handleExtension('extension-request', pending, { ...request, reason: 'changed' }, 'reader', db, config)).rejects.toMatchObject({ statusCode: 409 });
  });
  it('hides superseded and returned extension alerts from current unread counts', () => {
    const alert = { kind: 'EXTENSION_REQUESTED' as const, dueDate: loan.dueDate, extensionVersion: 1, extensionRequestId: request.requestId };
    expect(alertCurrent(alert, pending)).toBe(true); expect(alertCurrent(alert, { ...pending, extensionVersion: 2 })).toBe(false); expect(alertCurrent(alert, { ...pending, status: 'RETURNED' })).toBe(false);
  });
  it('suppresses an old reminder after approval extends its expected deadline', async () => {
    send.mockReset().mockResolvedValue({ Item: { ...loan, dueDate: request.requestedDueDate } });
    const result = await deliverReminder({ loanId: loan.loanId, kind: 'DUE_SOON', expectedDueDate: loan.dueDate, expectedPlanVersion: 0 }, db, config);
    expect(result).toEqual({ delivered: false }); expect(send).toHaveBeenCalledTimes(1);
  });
});
