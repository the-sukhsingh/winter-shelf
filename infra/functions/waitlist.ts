import { z } from 'zod';
import { GetCommand, QueryCommand, DeleteCommand, TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { campusToday } from '../../shared/loan-rules.js';
import { readerOffer, waitlistOrder, type WaitlistEntry, type WaitlistState } from '../../shared/waitlist-rules.js';
import { decodeCursor, encodeCursor } from './validation.js';
import { LoanError } from './pickup.js';
export interface WaitlistMember { copyId: string; userId: string; campusId: string; joinId: string; joinedAt: string }
export interface WaitlistConfig { waitlist: string; books: string; loans: string; users: string; campusId: string }
export const waitlistSchema = z.object({ joinId: z.uuid() }).strict();
export async function copyWaiters(db: DynamoDBDocumentClient, table: string, copyId: string, campusId: string): Promise<WaitlistMember[]> {
  const rows: WaitlistMember[] = []; let cursor: Record<string, any> | undefined;
  do { const page = await db.send(new QueryCommand({ TableName: table, KeyConditionExpression: 'copyId = :copy', ExpressionAttributeValues: { ':copy': copyId }, ConsistentRead: true, ExclusiveStartKey: cursor })); rows.push(...(page.Items ?? []).filter(row => row.campusId === campusId) as WaitlistMember[]); cursor = page.LastEvaluatedKey; } while (cursor);
  return rows.sort(waitlistOrder);
}
export const copyAvailable = (book: Record<string, any> | undefined, campusId: string) => !!book && book.campusId === campusId && book.status === 'AVAILABLE' && !book.activeLoanId && book.availableUntil >= campusToday();
export function presentWaiter(member: WaitlistMember, rows: WaitlistMember[], available: boolean, book?: Record<string, any>): WaitlistEntry {
  const offer = book ? readerOffer(book, member.userId, member.joinId) : undefined; const held = !!(book?.waitlistOffer || book?.waitlistPending);
  return { ...(offer ? { offer } : {}), held, copyId: member.copyId, joinId: member.joinId, joinedAt: member.joinedAt, position: rows.findIndex(row => row.userId === member.userId) + 1, total: rows.length, available: available && (!held || offer?.state === 'OFFERED') };
}
export async function handleWaitlist(event: APIGatewayProxyEventV2WithJWTAuthorizer, body: unknown, userId: string, db: DynamoDBDocumentClient, config: WaitlistConfig) {
  const get = async (table: string, key: Record<string, string>) => (await db.send(new GetCommand({ TableName: table, Key: key, ConsistentRead: true }))).Item;
  if (event.routeKey === 'GET /me/waitlist') {
    let cursor: Record<string, string> | undefined;
    try { cursor = decodeCursor(event.queryStringParameters?.cursor); if (cursor && (cursor.userId !== userId || !cursor.copyId || !cursor.joinedAt || Object.keys(cursor).some(key => !['copyId', 'userId', 'joinedAt'].includes(key)))) throw new Error(); } catch { throw new LoanError(400, 'Invalid page cursor.'); }
    const page = await db.send(new QueryCommand({ TableName: config.waitlist, IndexName: 'userId-joinedAt', KeyConditionExpression: 'userId = :user', ExpressionAttributeValues: { ':user': userId }, ScanIndexForward: false, Limit: 24, ExclusiveStartKey: cursor }));
    const entries = [];
    for (const item of page.Items ?? []) {
      if (item.campusId !== config.campusId) continue;
      const current = await get(config.waitlist, { copyId: item.copyId, userId });
      if (!current || current.joinId !== item.joinId) continue;
      const book = await get(config.books, { copyId: item.copyId }); const rows = await copyWaiters(db, config.waitlist, item.copyId, config.campusId);
      if (!rows.some(row => row.userId === userId && row.joinId === item.joinId)) continue;
      entries.push({ ...presentWaiter(current as WaitlistMember, rows, copyAvailable(book, config.campusId), book), title: book?.campusId === config.campusId ? book.title : 'Copy no longer listed', status: book?.campusId === config.campusId ? book.status : 'UNLISTED', availableUntil: book?.campusId === config.campusId ? book.availableUntil : undefined });
    }
    return { statusCode: 200, data: { entries, nextCursor: encodeCursor(page.LastEvaluatedKey) } };
  }
  const copyId = event.pathParameters?.copyId ?? '';
  if (event.routeKey === 'POST /books/{copyId}/waitlist/leave') {
    const input = waitlistSchema.parse(body); const member = await get(config.waitlist, { copyId, userId });
    if (!member) return { statusCode: 200, data: { left: true } };
    if (member.campusId !== config.campusId || member.joinId !== input.joinId) throw new LoanError(409, 'Your waitlist entry changed. Refresh before leaving.');
    const book = await get(config.books, { copyId }); const ownOffer = book?.waitlistOffer?.userId === userId && book.waitlistOffer.joinId === input.joinId ? book.waitlistOffer : undefined;
    if (ownOffer?.state === 'CLAIMED') throw new LoanError(409, 'Cancel your pending borrowing request to release this claimed offer.');
    try { await db.send(new TransactWriteCommand({ TransactItems: [
      { Delete: { TableName: config.waitlist, Key: { copyId, userId }, ConditionExpression: 'campusId = :campus AND joinId = :join', ExpressionAttributeValues: { ':campus': config.campusId, ':join': input.joinId } } },
      ...(book?.campusId === config.campusId ? [{ Update: { TableName: config.books, Key: { copyId },
        UpdateExpression: ownOffer ? 'SET waitlistPending = :pending REMOVE waitlistOffer ADD waitlistRevision :one' : 'ADD waitlistRevision :one',
        ConditionExpression: ownOffer ? 'campusId = :campus AND waitlistOffer.offerId = :offer AND waitlistOffer.#state = :offered' : 'campusId = :campus AND (attribute_not_exists(waitlistOffer) OR waitlistOffer.userId <> :user OR waitlistOffer.joinId <> :join)',
        ...(ownOffer ? { ExpressionAttributeNames: { '#state': 'state' } } : {}),
        ExpressionAttributeValues: { ':campus': config.campusId, ':one': 1, ...(ownOffer ? { ':pending': true, ':offer': ownOffer.offerId, ':offered': 'OFFERED' } : { ':user': userId, ':join': input.joinId }) } } }] : []),
    ] })); }
    catch (error) { if ((error as Error).name === 'TransactionCanceledException') throw new LoanError(409, 'Your waitlist entry or offer changed. Refresh before leaving.'); throw error; }
    return { statusCode: 200, data: { left: true } };
  }
  const book = await get(config.books, { copyId });
  if (!book || book.campusId !== config.campusId) throw new LoanError(404, 'Book not found.');
  const status = async (): Promise<WaitlistState> => {
    const rows = await copyWaiters(db, config.waitlist, copyId, config.campusId); const own = rows.find(row => row.userId === userId);
    const activeLoan = book.activeLoanId ? await get(config.loans, { loanId: book.activeLoanId }) : undefined;
    const held = !!(book.waitlistOffer || book.waitlistPending); const offer = readerOffer(book, userId, own?.joinId);
    const reason = book.ownerId === userId ? 'You own this copy.' : activeLoan?.borrowerId === userId ? 'This copy is already reserved for you or borrowed by you.' : book.availableUntil < campusToday() ? 'This copy’s availability window has ended.' : !['RESERVED', 'BORROWED'].includes(book.status) && !held ? 'This copy is available. You can request it now.' : undefined;
    return { entry: own ? presentWaiter(own, rows, copyAvailable(book, config.campusId), book) : null, total: rows.length, canJoin: !reason && !own, held, offer, reason };
  };
  if (event.routeKey === 'GET /books/{copyId}/waitlist') return { statusCode: 200, data: await status() };
  const input = waitlistSchema.parse(body);
  const existing = await get(config.waitlist, { copyId, userId });
  if (existing?.campusId === config.campusId) return { statusCode: 200, data: await status() };
  const profile = await get(config.users, { userId });
  if (!profile || profile.campusId !== config.campusId) throw new LoanError(409, 'Create your campus profile before joining a waitlist.');
  if (book.ownerId === userId) throw new LoanError(400, 'You cannot join the waitlist for your own copy.');
  const releasedHold = book.status === 'AVAILABLE' && !!(book.waitlistOffer || book.waitlistPending);
  if ((!releasedHold && (!['RESERVED', 'BORROWED'].includes(book.status) || !book.activeLoanId)) || book.availableUntil < campusToday()) throw new LoanError(409, 'Join a waitlist while the copy is reserved or borrowed and within its availability window.');
  const loan = releasedHold ? undefined : await get(config.loans, { loanId: book.activeLoanId });
  if (!releasedHold && (!loan || loan.campusId !== config.campusId || loan.copyId !== copyId || loan.borrowerId === userId)) throw new LoanError(409, 'This copy is already reserved for you, borrowed by you, or its loan changed.');
  const item: WaitlistMember = { copyId, userId, campusId: config.campusId, joinId: input.joinId, joinedAt: new Date().toISOString() };
  try { await db.send(new TransactWriteCommand({ TransactItems: [
    { Update: { TableName: config.books, Key: { copyId }, UpdateExpression: 'ADD waitlistRevision :one',
      ConditionExpression: `campusId = :campus AND ownerId <> :user AND availableUntil >= :today AND ${releasedHold ? '#status = :available AND (attribute_exists(waitlistOffer) OR attribute_exists(waitlistPending))' : '#status IN (:reserved, :borrowed) AND activeLoanId = :loan'}`,
      ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':one': 1, ':campus': config.campusId, ':user': userId, ':today': campusToday(), ...(releasedHold ? { ':available': 'AVAILABLE' } : { ':reserved': 'RESERVED', ':borrowed': 'BORROWED', ':loan': book.activeLoanId }) } } },
    ...(!releasedHold ? [{ ConditionCheck: { TableName: config.loans, Key: { loanId: book.activeLoanId }, ConditionExpression: '#status IN (:approved, :borrowed) AND copyId = :copy AND campusId = :campus AND borrowerId <> :user', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':approved': 'APPROVED', ':borrowed': 'BORROWED', ':copy': copyId, ':campus': config.campusId, ':user': userId } } }] : []),
    { Put: { TableName: config.waitlist, Item: item, ConditionExpression: 'attribute_not_exists(copyId)' } },
  ] })); } catch (error) {
    if ((error as Error).name === 'TransactionCanceledException') { const current = await get(config.waitlist, { copyId, userId }); if (current?.campusId === config.campusId) return { statusCode: 200, data: await status() }; throw new LoanError(409, 'The copy changed while joining. Refresh to see whether it is available.'); } throw error;
  }
  return { statusCode: 201, data: await status() };
}
