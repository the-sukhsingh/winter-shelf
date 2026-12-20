import { describe, it, expect, vi } from 'vitest';
import { alertCurrent, reminderSchedules, reminderThreshold, type ReminderInput } from '../../shared/notification-rules.js';
import { alertRecord, loanNotificationWrites, handleAlerts } from '../functions/alerts.js';
import { deliverReminder, reminderSchema } from '../functions/reminders.js';
import type { Loan } from '../../shared/loan-rules.js';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
const loan: Loan = { loanId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', copyId: 'copy', ownerId: 'owner', borrowerId: 'reader', ownerName: 'Owner', borrowerName: 'Reader', campusId: 'campus', titleSnapshot: 'Winter book', pickupLocation: 'Library', pickupDate: '2026-12-18', dueDate: '2026-12-20', status: 'BORROWED', createdAt: '2026-12-18T04:00:00Z' };
const now = new Date('2026-12-19T06:00:00Z');
const input: ReminderInput = { loanId: loan.loanId, kind: 'DUE_SOON', expectedDueDate: loan.dueDate, expectedPlanVersion: 0 };
const config = { loans: 'loans', alerts: 'alerts', campusId: 'campus' };
function client(item: unknown = loan) { const send = vi.fn().mockResolvedValueOnce({ Item: item }).mockResolvedValue({}); return { send, db: { send } as unknown as DynamoDBDocumentClient }; }
describe('private loan activity', () => {
  it('sends atomic events to the other party and gives retries a stable identifier', () => {
    const [a] = loanNotificationWrites('alerts', loan, 'REQUEST_RECEIVED', 'reader', 'request', now.toISOString());
    expect(a.Put.Item.userId).toBe('owner'); expect(a.Put.ConditionExpression).toBe('attribute_not_exists(notificationId)');
    expect(loanNotificationWrites('alerts', loan, 'REQUEST_RECEIVED', 'reader', 'request', 'later')[0].Put.Item.notificationId).toBe(a.Put.Item.notificationId);
    expect(loanNotificationWrites(undefined, loan, 'REQUEST_RECEIVED', 'reader', 'request', 'now')).toEqual([]);
  });
  it('copies only safe context, never pickup secrets or reader notes', () => {
    const record = alertRecord({ ...loan, pickupCodeHash: 'secret', journeyNote: { text: 'private' } } as unknown as Loan, 'PICKUP_COMPLETED', 'reader', 'pickup', now.toISOString());
    expect(JSON.stringify(record)).not.toContain('secret'); expect(JSON.stringify(record)).not.toContain('private');
    expect(record).not.toHaveProperty('pickupCodeHash');
  });
  it('marks superseded proposals and returned reminders as earlier updates', () => {
    expect(alertCurrent({ kind: 'PICKUP_PROPOSED', dueDate: loan.dueDate, planVersion: 1 }, { ...loan, status: 'APPROVED', pickupPlanVersion: 2 })).toBe(false);
    expect(alertCurrent({ kind: 'DUE_SOON', dueDate: loan.dueDate }, { ...loan, status: 'RETURNED' }, now)).toBe(false);
    expect(alertCurrent({ kind: 'REQUEST_APPROVED', dueDate: loan.dueDate }, loan)).toBe(false);
  });
  it('rejects another user’s cursor before querying', async () => {
    const { db, send } = client(); const cursor = Buffer.from(JSON.stringify({ userId: 'other', notificationId: 'id', createdAt: 'now' })).toString('base64url');
    await expect(handleAlerts({ routeKey: 'GET /me/alerts', queryStringParameters: { cursor } } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer, 'reader', db, config)).rejects.toThrow('Invalid page cursor'); expect(send).not.toHaveBeenCalled();
  });
  it('guards read updates by recipient and campus and preserves first read time', async () => {
    const { db, send } = client(); await handleAlerts({ routeKey: 'POST /alerts/{notificationId}/read', pathParameters: { notificationId: 'id' } } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer, 'reader', db, config);
    expect(send.mock.calls[0][0].input).toMatchObject({ ConditionExpression: 'userId = :user AND campusId = :campus', UpdateExpression: 'SET readAt = if_not_exists(readAt, :now)' });
  });
});
describe('AWS reminder planning and delivery', () => {
  it('plans three return reminders at 9am IST, with late same-day catch-up', () => {
    const jobs = reminderSchedules(loan, now); expect(jobs.map(x => x.input.kind)).toEqual(['DUE_SOON', 'DUE_TODAY', 'OVERDUE']);
    expect(Date.parse(jobs[0].at)).toBeGreaterThanOrEqual(now.getTime() + 90000);
    expect(jobs[1].at).toBe('2026-12-20T03:30:00.000Z'); expect(jobs[2].at).toBe('2026-12-21T03:30:00.000Z');
  });
  it('uses campus calendar across UTC midnight and skips outdated stages', () => {
    expect(reminderSchedules(loan, new Date('2026-12-19T20:00:00Z')).map(x => x.input.kind)).toEqual(['DUE_TODAY', 'OVERDUE']);
    expect(reminderSchedules(loan, new Date('2026-12-22T06:00:00Z')).map(x => x.input.kind)).toEqual(['OVERDUE']);
  });
  it.each(['RETURNED', 'CANCELLED', 'REQUESTED', 'DECLINED'] as const)('does not schedule reminders for %s', status => { expect(reminderSchedules({ ...loan, status }, now)).toEqual([]); });
  it('schedules pickup only for a confirmed future appointment', () => {
    const arranged: Loan = { ...loan, status: 'APPROVED', pickupPlanVersion: 2, pickupPlan: { proposalId: 'p', at: '2026-12-19T06:30:00Z', state: 'CONFIRMED', location: 'Library', note: '', proposedBy: 'reader', proposedAt: 'earlier' } };
    expect(reminderSchedules(arranged, now)).toHaveLength(1); expect(reminderSchedules(arranged, now)[0].input.expectedPlanVersion).toBe(2);
    expect(reminderSchedules({ ...arranged, pickupPlan: { ...arranged.pickupPlan!, state: 'PROPOSED' } }, now)).toEqual([]);
    expect(reminderSchedules(arranged, new Date('2026-12-19T07:00:00Z'))).toEqual([]);
  });
  it('checks status and due date in the same transaction as deduplicated delivery', async () => {
    const { db, send } = client(); expect(await deliverReminder(input, db, config, now)).toEqual({ delivered: true });
    const items = send.mock.calls[1][0].input.TransactItems; expect(items).toHaveLength(2); expect(items[0].ConditionCheck.ConditionExpression).toContain('#status = :status AND dueDate = :due'); expect(items[1].Put.Item.userId).toBe('reader');
  });
  it.each([{ ...loan, status: 'RETURNED' }, { ...loan, dueDate: '2026-12-21' }, { ...loan, campusId: 'other' }, undefined])('suppresses a stale, missing or completed loan', async item => {
    const { db, send } = client(item ?? null); expect(await deliverReminder(input, db, config, now)).toEqual({ delivered: false }); expect(send).toHaveBeenCalledTimes(1);
  });
  it('does not deliver early and does not accept an event-supplied clock or recipient', async () => {
    const { db, send } = client(); expect(await deliverReminder(input, db, config, new Date(reminderThreshold(loan, 'DUE_SOON') - 1))).toEqual({ delivered: false }); expect(send).toHaveBeenCalledTimes(1);
    expect(reminderSchema.safeParse({ ...input, now: '2099-01-01', userId: 'other' }).success).toBe(false);
  });
  it('overdue notices go to both parties once; conditional races and replays are harmless', async () => {
    const { db, send } = client(); await deliverReminder({ ...input, kind: 'OVERDUE' }, db, config, new Date('2026-12-21T06:00:00Z'));
    expect(send.mock.calls[1][0].input.TransactItems.slice(1).map((row: any) => row.Put.Item.userId)).toEqual(['reader', 'owner']);
    const duplicate = client(); duplicate.send.mockRejectedValueOnce({ name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'ConditionalCheckFailed' }] });
    expect(await deliverReminder(input, duplicate.db, config, now)).toEqual({ delivered: false });
  });
});
