import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { handleWaitlist, copyWaiters, type WaitlistMember } from '../functions/waitlist.js';

const config = { books: 'books', loans: 'loans', users: 'users', waitlist: 'waitlist', alerts: 'alerts', campusId: 'campus' };
const joinId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const book = { copyId: 'copy', campusId: 'campus', ownerId: 'owner', title: 'Winter book', status: 'BORROWED', activeLoanId: 'loan', availableUntil: '2026-12-31' };
const loan = { loanId: 'loan', copyId: 'copy', borrowerId: 'borrowing-reader', campusId: 'campus', status: 'BORROWED' };
const first: WaitlistMember = { copyId: 'copy', userId: 'first-reader', campusId: 'campus', joinedAt: '2026-12-19T06:00:00Z', joinId: 'first-join' };
const own: WaitlistMember = { copyId: 'copy', userId: 'reader', campusId: 'campus', joinedAt: '2026-12-19T06:01:00Z', joinId };
const event = (routeKey: string, cursor?: string) => ({ routeKey, pathParameters: { copyId: 'copy' }, queryStringParameters: cursor ? { cursor } : undefined } as any);
function client(options: { book?: any; loan?: any; rows?: WaitlistMember[]; existing?: any; profile?: any } = {}) {
  const send = vi.fn(async (command: any): Promise<any> => {
    const input = command.input;
    if (command instanceof GetCommand) return { Item: input.TableName === 'books' ? options.book ?? book : input.TableName === 'loans' ? options.loan ?? loan : input.TableName === 'users' ? options.profile ?? { userId: 'reader', campusId: 'campus' } : options.existing };
    if (command instanceof QueryCommand) return { Items: options.rows ?? [] };
    return {};
  });
  return { send, db: { send } as any };
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-19T06:02:00Z')); });
afterEach(() => vi.useRealTimers());
describe('private ordered copy waitlist', () => {
  it('presents only own membership, position and aggregate count, ordered by join time', async () => {
    const { db } = client({ rows: [own, first] }); const response = await handleWaitlist(event('GET /books/{copyId}/waitlist'), {}, 'reader', db, config);
    expect(response.data).toMatchObject({ entry: { position: 2, total: 2, joinId }, canJoin: false });
    expect(JSON.stringify(response.data)).not.toContain('first-reader'); expect(JSON.stringify(response.data)).not.toContain('first-join'); expect(JSON.stringify(response.data)).not.toContain('userId');
  });
  it('reads all pages consistently and breaks simultaneous joins deterministically', async () => {
    const { db, send } = client(); send.mockResolvedValueOnce({ Items: [{ ...own, joinedAt: first.joinedAt }], LastEvaluatedKey: { copyId: 'copy', userId: 'reader' } }).mockResolvedValueOnce({ Items: [first] });
    expect((await copyWaiters(db, 'waitlist', 'copy', 'campus')).map(row => row.userId)).toEqual(['first-reader', 'reader']); expect(send.mock.calls[0][0].input.ConsistentRead).toBe(true);
  });
  it('guards join against a concurrent return and checks that the current borrower is someone else', async () => {
    const { db, send } = client(); expect((await handleWaitlist(event('POST /books/{copyId}/waitlist'), { joinId }, 'reader', db, config)).statusCode).toBe(201);
    const writes = send.mock.calls.find(([command]) => command instanceof TransactWriteCommand)![0].input.TransactItems;
    expect(writes[0].Update.ConditionExpression).toContain('activeLoanId = :loan'); expect(writes[1].ConditionCheck.ConditionExpression).toContain('borrowerId <> :user'); expect(writes[2].Put).toMatchObject({ ConditionExpression: 'attribute_not_exists(copyId)', Item: { userId: 'reader', joinId, campusId: 'campus' } });
  });
  it.each([
    ['owner', {}, 400], ['borrowing-reader', {}, 409], ['reader', { book: { ...book, status: 'AVAILABLE', activeLoanId: undefined } }, 409],
    ['reader', { book: { ...book, availableUntil: '2026-12-18' } }, 409], ['reader', { profile: { campusId: 'other' } }, 409], ['reader', { book: { ...book, campusId: 'other' } }, 404],
  ] as const)('rejects ineligible join %s %#', async (user, options, statusCode) => { const { db } = client(options); await expect(handleWaitlist(event('POST /books/{copyId}/waitlist'), { joinId }, user, db, config)).rejects.toMatchObject({ statusCode }); });
  it('rejects injected identities and invalid join identifiers', async () => {
    const { db } = client(); for (const input of [{ joinId, userId: 'victim' }, { joinId: 'bad' }]) await expect(handleWaitlist(event('POST /books/{copyId}/waitlist'), input, 'reader', db, config)).rejects.toThrow();
  });
  it('keeps the original position when the same person joins again', async () => {
    const { db, send } = client({ existing: own, rows: [first, own] }); const result = await handleWaitlist(event('POST /books/{copyId}/waitlist'), { joinId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }, 'reader', db, config);
    expect(result.statusCode).toBe(200); expect(result.data).toMatchObject({ entry: { joinId, position: 2 } }); expect(send.mock.calls.some(([command]) => command instanceof TransactWriteCommand)).toBe(false);
  });
  it('treats a duplicate join race as success only if its own membership exists', async () => {
    const { db, send } = client({ rows: [own] }); let writes = false;
    send.mockImplementation(async (command: any) => {
      if (command instanceof TransactWriteCommand) { writes = true; throw { name: 'TransactionCanceledException' }; }
      if (command instanceof QueryCommand) return { Items: [own] };
      return { Item: command.input.TableName === 'books' ? book : command.input.TableName === 'loans' ? loan : command.input.TableName === 'users' ? { campusId: 'campus' } : writes ? own : undefined };
    });
    expect((await handleWaitlist(event('POST /books/{copyId}/waitlist'), { joinId }, 'reader', db, config)).statusCode).toBe(200);
  });
  it('leaves only the authenticated person’s current join and rejects stale leave requests', async () => {
    const { db, send } = client({existing:own}); await handleWaitlist(event('POST /books/{copyId}/waitlist/leave'), {joinId}, 'reader', db, config);
    const command=send.mock.calls.find(([command])=>command instanceof TransactWriteCommand)![0]; expect(command.input.TransactItems[0].Delete).toMatchObject({Key:{copyId:'copy',userId:'reader'},ConditionExpression:'campusId = :campus AND joinId = :join'});
    expect(command.input.TransactItems[1].Update.UpdateExpression).toContain('waitlistRevision');
    const stale=client({existing:{...own,joinId:'new-join'}});await expect(handleWaitlist(event('POST /books/{copyId}/waitlist/leave'),{joinId},'reader',stale.db,config)).rejects.toMatchObject({statusCode:409});
  });
  it('accepts its own joinedAt cursor for later pages', async () => {
    const {db}=client({existing:own,rows:[own]});const cursor=Buffer.from(JSON.stringify({userId:'reader',copyId:'copy',joinedAt:own.joinedAt})).toString('base64url');
    expect((await handleWaitlist(event('GET /me/waitlist',cursor),{},'reader',db,config)).statusCode).toBe(200);
  });
  it('rejects another user’s list cursor without querying', async () => {
    const { db, send } = client(); const cursor = Buffer.from(JSON.stringify({ userId: 'victim', copyId: 'copy', joinedAt: 'now' })).toString('base64url');
    await expect(handleWaitlist(event('GET /me/waitlist', cursor), {}, 'reader', db, config)).rejects.toMatchObject({ statusCode: 400 }); expect(send).not.toHaveBeenCalled();
  });
});
