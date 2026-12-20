import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { handleLoans, isLoanConflict } from '../functions/loans.js';
import { campusToday, loanDateProblem, type Loan } from '../../shared/loan-rules.js';

const send = vi.fn();
const db = { send } as unknown as DynamoDBDocumentClient;
const config = { loans: 'loans', users: 'users', books: 'books', campusId: 'campus-001' };
const input = { loanId: '67ff2d6e-3b7e-4c2a-8a1a-5de27eb39f59', copyId: 'b4a357cd-20ca-48d5-897d-1fc60db60c20', pickupDate: '2099-12-20', dueDate: '2099-12-30' };
const book = { copyId: input.copyId, ownerId: 'owner', ownerName: 'Owner', campusId: 'campus-001', title: 'Winter stories', pickupLocation: 'Library', status: 'AVAILABLE', availableFrom: '2099-12-01', availableUntil: '2100-01-01' };
const loan: Loan = { ...input, campusId: 'campus-001', ownerId: 'owner', borrowerId: 'reader', ownerName: 'Owner', borrowerName: 'Reader', titleSnapshot: 'Winter stories', pickupLocation: 'Library', status: 'REQUESTED', createdAt: '2099-12-17T10:00:00Z' };
function event(routeKey: string) { return { routeKey, pathParameters: { loanId: input.loanId } } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer; }
const act = (action: string, user = 'owner') => handleLoans(event(`POST /loans/{loanId}/${action}`), {}, user, db, config);
beforeEach(() => send.mockReset());
describe('loan authorization and state transitions', () => {
  it('atomically checks the available copy while creating a pending request', async () => {
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({ Item: book }).mockResolvedValueOnce({ Item: { displayName: 'Reader', campusId: 'campus-001' } }).mockResolvedValueOnce({});
    const result = await handleLoans(event('POST /loans'), input, 'reader', db, config);
    expect(result?.statusCode).toBe(201);
    const write = send.mock.calls[3][0].input;
    expect(write.TransactItems).toHaveLength(2);
    expect(write.TransactItems[0].ConditionCheck.Key).toEqual({ copyId: input.copyId });
    expect(write.TransactItems[1].Put.Item).toMatchObject({ borrowerId: 'reader', ownerId: 'owner', status: 'REQUESTED' });
  });
  it('replays a request ID without creating another loan', async () => {
    send.mockResolvedValueOnce({ Item: loan });
    expect((await handleLoans(event('POST /loans'), input, 'reader', db, config))?.statusCode).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('rejects ownership injection in request bodies', async () => {
    await expect(handleLoans(event('POST /loans'), { ...input, ownerId: 'attacker' }, 'reader', db, config)).rejects.toMatchObject({ name: 'ZodError' });
    expect(send).not.toHaveBeenCalled();
  });
  it('prevents borrowing your own copy', async () => {
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({ Item: book });
    await expect(handleLoans(event('POST /loans'), input, 'owner', db, config)).rejects.toMatchObject({ statusCode: 400 });
  });
  it('rejects another campus and already reserved copies', async () => {
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({ Item: { ...book, campusId: 'other' } });
    await expect(handleLoans(event('POST /loans'), input, 'reader', db, config)).rejects.toMatchObject({ statusCode: 404 });
    send.mockResolvedValueOnce({}).mockResolvedValueOnce({ Item: { ...book, status: 'RESERVED' } });
    await expect(handleLoans(event('POST /loans'), input, 'reader', db, config)).rejects.toMatchObject({ statusCode: 409 });
  });
  it('does not let the borrower approve or decline', async () => {
    for (const action of ['approve', 'decline']) {
      send.mockResolvedValueOnce({ Item: loan });
      await expect(act(action, 'reader')).rejects.toMatchObject({ statusCode: 403 });
    }
  });
  it('does not disclose a loan to an unrelated reader', async () => {
    send.mockResolvedValueOnce({ Item: loan });
    await expect(handleLoans(event('GET /loans/{loanId}'), {}, 'stranger', db, config)).rejects.toMatchObject({ statusCode: 404 });
  });
  it('approves and reserves in one transaction guarded by AVAILABLE and an empty active loan', async () => {
    send.mockResolvedValueOnce({ Item: loan }).mockResolvedValueOnce({ Item: book }).mockResolvedValueOnce({});
    expect((await act('approve'))?.data).toMatchObject({ loan: { status: 'APPROVED' } });
    const writes = send.mock.calls[2][0].input.TransactItems;
    expect(writes).toHaveLength(2);
    expect(writes[0].Update.ExpressionAttributeValues[':expected']).toBe('REQUESTED');
    expect(writes[1].Update.ConditionExpression).toContain('attribute_not_exists(activeLoanId)');
    expect(writes[1].Update.ExpressionAttributeValues).toMatchObject({ ':available': 'AVAILABLE', ':loan': loan.loanId });
  });
  it('rejects approval after its pickup date has passed', async () => {
    send.mockResolvedValueOnce({ Item: { ...loan, pickupDate: '2000-01-01' } }).mockResolvedValueOnce({ Item: book });
    await expect(act('approve')).rejects.toMatchObject({ statusCode: 409 });
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('declines a pending request without changing the copy', async () => {
    send.mockResolvedValueOnce({ Item: loan }).mockResolvedValueOnce({});
    expect((await act('decline'))?.data).toMatchObject({ loan: { status: 'DECLINED' } });
    expect(send.mock.calls[1][0].input.TransactItems).toHaveLength(1);
  });
  it('cancels a pending request without releasing anyone else’s reservation', async () => {
    send.mockResolvedValueOnce({ Item: loan }).mockResolvedValueOnce({});
    expect((await act('cancel', 'reader'))?.data).toMatchObject({ loan: { status: 'CANCELLED', cancelledBy: 'reader' } });
    expect(send.mock.calls[1][0].input.TransactItems).toHaveLength(1);
  });
  it('cancels an approval atomically and releases only the matching reservation', async () => {
    send.mockResolvedValueOnce({ Item: { ...loan, status: 'APPROVED' } }).mockResolvedValueOnce({});
    await act('cancel');
    const writes = send.mock.calls[1][0].input.TransactItems;
    expect(writes).toHaveLength(2);
    expect(writes[1].Update.ConditionExpression).toContain('activeLoanId = :loan');
    expect(writes[1].Update.ExpressionAttributeValues[':loan']).toBe(loan.loanId);
  });
  it('replaying an old cancellation never touches the copy', async () => {
    send.mockResolvedValueOnce({ Item: { ...loan, status: 'CANCELLED' } });
    expect((await act('cancel'))?.data).toMatchObject({ loan: { status: 'CANCELLED' } });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('blocks invalid transitions after approval, decline, and pickup', async () => {
    for (const [status, action] of [['APPROVED', 'decline'], ['DECLINED', 'approve'], ['BORROWED', 'cancel'], ['RETURNED', 'cancel']]) {
      send.mockResolvedValueOnce({ Item: { ...loan, status } });
      await expect(act(action)).rejects.toMatchObject({ statusCode: 409 });
    }
  });
  it('rejects pagination belonging to another reader', async () => {
    const queryEvent = event('GET /me/loans'); queryEvent.queryStringParameters = { cursor: Buffer.from(JSON.stringify({ loanId: loan.loanId, createdAt: loan.createdAt, borrowerId: 'stranger' })).toString('base64url') };
    await expect(handleLoans(queryEvent, {}, 'reader', db, config)).rejects.toMatchObject({ statusCode: 400 });
    expect(send).not.toHaveBeenCalled();
  });
});
describe('dates and conflict reporting', () => {
  it('uses the campus timezone across UTC midnight boundaries', () => {
    expect(campusToday(new Date('2026-12-17T20:00:00Z'))).toBe('2026-12-18');
  });
  it('rejects past dates, reversed ranges, and dates beyond the owner’s window', () => {
    expect(loanDateProblem('2099-11-30', '2099-12-20', book, '2099-12-01')).toBeTruthy();
    expect(loanDateProblem('2099-12-20', '2099-12-19', book, '2099-12-01')).toBeTruthy();
    expect(loanDateProblem('2099-12-20', '2100-01-02', book, '2099-12-01')).toBeTruthy();
    expect(loanDateProblem('2099-12-20', '2099-12-30', book, '2099-12-01')).toBeNull();
  });
  it('maps only conditional and concurrency conflicts to 409', () => {
    expect(isLoanConflict({ name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'ConditionalCheckFailed' }] })).toBe(true);
    expect(isLoanConflict({ name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'TransactionConflict' }] })).toBe(true);
    expect(isLoanConflict({ name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'ValidationError' }] })).toBe(false);
  });
});
