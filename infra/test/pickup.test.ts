import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { handleHandover, hashPickupCode, presentLoan, type StoredLoan } from '../functions/pickup.js';
import { handleLoans } from '../functions/loans.js';
import { loanDue, pickupDateProblem } from '../../shared/loan-rules.js';

const send = vi.fn();
const db = { send } as unknown as DynamoDBDocumentClient;
const config = { loans: 'loans', books: 'books', campusId: 'campus-001' };
const code = '654321';
const base: StoredLoan = { loanId: 'loan-1', copyId: 'copy-1', campusId: 'campus-001', ownerId: 'owner', borrowerId: 'reader', ownerName: 'Owner', borrowerName: 'Reader', titleSnapshot: 'Winter stories', pickupLocation: 'Library', pickupDate: '2026-12-17', dueDate: '2026-12-25', status: 'APPROVED', createdAt: '2026-12-17T09:00:00Z' };
const coded = (): StoredLoan => ({ ...base, pickupCodeHash: hashPickupCode(base.loanId, 'salt', code), pickupCodeSalt: 'salt', pickupCodeAttempts: 0, pickupCodeIssuedAt: '2026-12-17T09:59:00Z', pickupCodeExpiresAt: '2026-12-17T10:09:00Z' });
beforeEach(() => { send.mockReset(); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-17T10:00:00Z')); });
afterEach(() => vi.useRealTimers());
describe('pickup codes and handovers', () => {
  it('returns a six-digit code only to its borrower and stores a salted hash', async () => {
    send.mockResolvedValueOnce({});
    const result = await handleHandover('pickup-code', base, {}, 'reader', db, config);
    expect(result.data).toMatchObject({ code: expect.stringMatching(/^\d{6}$/), expiresAt: '2026-12-17T10:10:00.000Z' });
    const writes = send.mock.calls[0][0].input.TransactItems;
    expect(writes).toHaveLength(2);
    const values = writes[0].Update.ExpressionAttributeValues;
    expect(values[':hash']).toBe(hashPickupCode(base.loanId, values[':salt'], (result.data as { code: string }).code));
    expect(writes[1].ConditionCheck.ConditionExpression).toContain('activeLoanId = :loan');
    expect(result.data.loan).not.toHaveProperty('pickupCodeHash');
  });
  it('keeps code hashes, salts, attempts, and issue times out of every public loan', () => {
    const result = presentLoan(coded());
    for (const name of ['pickupCodeHash', 'pickupCodeSalt', 'pickupCodeAttempts', 'pickupCodeIssuedAt']) expect(result).not.toHaveProperty(name);
    expect(result.pickupCodeExpiresAt).toBeDefined();
    expect(presentLoan({ ...coded(), status: 'CANCELLED' })).not.toHaveProperty('pickupCodeExpiresAt');
  });
  it('sanitizes stored codes in both detail and incoming-list responses', async () => {
    send.mockResolvedValueOnce({ Item: coded() }).mockResolvedValueOnce({ Items: [coded()] });
    const detail = await handleLoans({ routeKey: 'GET /loans/{loanId}', pathParameters: { loanId: base.loanId } } as never, {}, 'owner', db, { ...config, users: 'users' });
    const list = await handleLoans({ routeKey: 'GET /me/incoming' } as never, {}, 'owner', db, { ...config, users: 'users' });
    expect(detail?.data).not.toHaveProperty('loan.pickupCodeHash');
    expect(list?.data).not.toHaveProperty('loans.0.pickupCodeHash');
    expect(list?.data).toMatchObject({ loans: [{ loanId: base.loanId, pickupCodeExpiresAt: expect.any(String) }] });
  });
  it('does not allow the owner to generate or the borrower to confirm', async () => {
    await expect(handleHandover('pickup-code', base, {}, 'owner', db, config)).rejects.toMatchObject({ statusCode: 403 });
    await expect(handleHandover('pickup', coded(), { code }, 'reader', db, config)).rejects.toMatchObject({ statusCode: 403 });
    expect(send).not.toHaveBeenCalled();
  });
  it('requires an approved reservation and the agreed pickup window', async () => {
    await expect(handleHandover('pickup-code', { ...base, status: 'REQUESTED' }, {}, 'reader', db, config)).rejects.toMatchObject({ statusCode: 409 });
    await expect(handleHandover('pickup-code', { ...base, pickupDate: '2026-12-18' }, {}, 'reader', db, config)).rejects.toMatchObject({ statusCode: 409 });
    await expect(handleHandover('pickup-code', { ...base, dueDate: '2026-12-16' }, {}, 'reader', db, config)).rejects.toMatchObject({ statusCode: 409 });
  });
  it('throttles regeneration and atomically checks the cooldown', async () => {
    await expect(handleHandover('pickup-code', { ...coded(), pickupCodeIssuedAt: '2026-12-17T09:59:50Z' }, {}, 'reader', db, config)).rejects.toMatchObject({ statusCode: 429 });
    send.mockResolvedValueOnce({});
    await handleHandover('pickup-code', coded(), {}, 'reader', db, config);
    expect(send.mock.calls[0][0].input.TransactItems[0].Update.ConditionExpression).toContain('pickupCodeIssuedAt <= :cooldown');
  });
  it('rejects an expired code before touching either record', async () => {
    await expect(handleHandover('pickup', { ...coded(), pickupCodeExpiresAt: '2026-12-17T09:59:59Z' }, { code }, 'owner', db, config)).rejects.toMatchObject({ statusCode: 410 });
    expect(send).not.toHaveBeenCalled();
  });
  it('rejects missing, malformed, and exhausted codes', async () => {
    await expect(handleHandover('pickup', base, { code }, 'owner', db, config)).rejects.toMatchObject({ statusCode: 409 });
    await expect(handleHandover('pickup', coded(), { code: '123' }, 'owner', db, config)).rejects.toMatchObject({ name: 'ZodError' });
    await expect(handleHandover('pickup', { ...coded(), pickupCodeAttempts: 5 }, { code }, 'owner', db, config)).rejects.toMatchObject({ statusCode: 429 });
  });
  it('counts wrong guesses atomically against the current code without changing copy status', async () => {
    send.mockResolvedValueOnce({});
    await expect(handleHandover('pickup', coded(), { code: '000000' }, 'owner', db, config)).rejects.toMatchObject({ statusCode: 400 });
    const write = send.mock.calls[0][0].input;
    expect(write.UpdateExpression).toBe('SET pickupCodeAttempts = pickupCodeAttempts + :one');
    expect(write.ConditionExpression).toContain('pickupCodeAttempts < :limit');
    expect(write.ExpressionAttributeValues[':salt']).toBe('salt');
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('does not misreport a failed guess update after regeneration or cancellation', async () => {
    send.mockRejectedValueOnce(Object.assign(new Error(), { name: 'ConditionalCheckFailedException' }));
    await expect(handleHandover('pickup', coded(), { code: '000000' }, 'owner', db, config)).rejects.toMatchObject({ statusCode: 409 });
  });
  it('consumes the code and marks both loan and matching copy borrowed in one transaction', async () => {
    send.mockResolvedValueOnce({});
    const result = await handleHandover('pickup', coded(), { code }, 'owner', db, config);
    expect(result.data.loan).toMatchObject({ status: 'BORROWED', pickedUpAt: '2026-12-17T10:00:00.000Z', pickupConfirmedBy: 'owner', dueStatus: 'UPCOMING', daysUntilDue: 8 });
    expect(result.data.loan).not.toHaveProperty('pickupCodeHash');
    const writes = send.mock.calls[0][0].input.TransactItems;
    expect(writes).toHaveLength(2);
    expect(writes[0].Update.UpdateExpression).toContain('REMOVE pickupCodeHash');
    expect(writes[0].Update.ConditionExpression).toContain('pickupCodeExpiresAt > :now');
    expect(writes[1].Update.ConditionExpression).toContain('activeLoanId = :loan');
  });
  it('cannot use a consumed code to confirm pickup twice', async () => {
    await expect(handleHandover('pickup', { ...base, status: 'BORROWED' }, { code }, 'owner', db, config)).rejects.toMatchObject({ statusCode: 409 });
    expect(send).not.toHaveBeenCalled();
  });
  it('only lets the owner confirm receipt, and only after pickup', async () => {
    await expect(handleHandover('return', { ...base, status: 'BORROWED' }, {}, 'reader', db, config)).rejects.toMatchObject({ statusCode: 403 });
    await expect(handleHandover('return', base, {}, 'owner', db, config)).rejects.toMatchObject({ statusCode: 409 });
  });
  it('returns and releases only the matching borrowed copy atomically', async () => {
    send.mockResolvedValueOnce({});
    const result = await handleHandover('return', { ...base, status: 'BORROWED' }, {}, 'owner', db, config);
    expect(result.data.loan).toMatchObject({ status: 'RETURNED', returnedBy: 'owner', dueStatus: 'RETURNED', daysUntilDue: null });
    const writes = send.mock.calls[0][0].input.TransactItems;
    expect(writes).toHaveLength(2);
    expect(writes[1].Update.ConditionExpression).toContain('activeLoanId = :loan');
    expect(writes[1].Update.UpdateExpression).toContain('REMOVE activeLoanId');
  });
  it('replaying a return never releases a later reservation', async () => {
    expect((await handleHandover('return', { ...base, status: 'RETURNED' }, {}, 'owner', db, config)).data.loan.status).toBe('RETURNED');
    expect(send).not.toHaveBeenCalled();
  });
});
describe('campus due-date tracking', () => {
  it('distinguishes upcoming, due-today, and overdue loans', () => {
    expect(loanDue({ status: 'BORROWED', dueDate: '2026-12-18' })).toEqual({ dueStatus: 'UPCOMING', daysUntilDue: 1 });
    expect(loanDue({ status: 'BORROWED', dueDate: '2026-12-17' })).toEqual({ dueStatus: 'DUE_TODAY', daysUntilDue: 0 });
    expect(loanDue({ status: 'BORROWED', dueDate: '2026-12-15' })).toEqual({ dueStatus: 'OVERDUE', daysUntilDue: -2 });
  });
  it('rolls due-today to overdue at midnight in India rather than UTC', () => {
    vi.setSystemTime(new Date('2026-12-17T18:30:00Z'));
    expect(loanDue({ status: 'BORROWED', dueDate: '2026-12-17' }).dueStatus).toBe('OVERDUE');
  });
  it('stops overdue status after return and does not count unpicked reservations as borrowed', () => {
    expect(loanDue({ status: 'RETURNED', dueDate: '2026-12-01' }).dueStatus).toBe('RETURNED');
    expect(loanDue({ status: 'APPROVED', dueDate: '2026-12-01' }).dueStatus).toBe('NOT_STARTED');
    expect(pickupDateProblem({ pickupDate: '2026-12-17', dueDate: '2026-12-17' })).toBeNull();
  });
});
