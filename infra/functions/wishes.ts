import { createHash } from 'node:crypto';
import { z } from 'zod';
import { BatchGetCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand, TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { bookTitleKey, normalizeBookText, wishMatches, type Wish } from '../../shared/wishlist-rules.js';
import { locationKeys, locationPart } from '../../shared/location-rules.js';
import { browseSchema, locationSchema } from './validation.js';
import { campusToday } from '../../shared/loan-rules.js';
import { LoanError } from './pickup.js';
import { decodeCursor, encodeCursor } from './validation.js';

export interface DiscoveryConfig { wishes: string; notifications: string; books: string; users: string; campusId: string }
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const inputSchema = z.object({ title: z.string().trim().min(1).max(160), author: z.string().trim().max(120).optional(), note: z.string().trim().max(240).default('') }).strict().refine(input => normalizeBookText(input.title).length > 0 && (!input.author || normalizeBookText(input.author).length > 0), { message: 'Enter a book title with letters or numbers.' });

export async function recordMatch(db: DynamoDBDocumentClient, config: DiscoveryConfig, wish: Wish, book: Record<string, any>) {
  if (!wishMatches(wish, book as any, campusToday())) return;
  const notificationId = hash(`${wish.wishId}:${book.copyId}`);
  try { await db.send(new TransactWriteCommand({ TransactItems: [
    { ConditionCheck: { TableName: config.wishes, Key: { wishId: wish.wishId }, ConditionExpression: '#status = :open AND userId = :user AND campusId = :campus', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':open': 'OPEN', ':user': wish.userId, ':campus': config.campusId } } },
    { Put: { TableName: config.notifications, Item: {
    notificationId, userId: wish.userId, campusId: config.campusId, wishId: wish.wishId,
    copyId: book.copyId, title: book.title, author: book.author, ownerName: book.ownerName, createdAt: new Date().toISOString(),
  }, ConditionExpression: 'attribute_not_exists(notificationId)' } },
  ] })); }
  catch (error) {
    const failure = error as { name?: string; CancellationReasons?: { Code?: string }[] };
    if (failure.name === 'ConditionalCheckFailedException') return;
    if (failure.name === 'TransactionCanceledException' && failure.CancellationReasons?.some(reason => reason.Code === 'ConditionalCheckFailed') && failure.CancellationReasons.every(reason => ['None', 'ConditionalCheckFailed'].includes(reason.Code ?? 'None'))) return;
    throw error;
  }
}
export async function matchWish(db: DynamoDBDocumentClient, config: DiscoveryConfig, wish: Wish) {
  if (wish.status !== 'OPEN') return;
  // One title at a time; pagination covers campuses with many copies of a title.
  let cursor: Record<string, any> | undefined;
  do {
    let result;
    try { result = await db.send(new QueryCommand({ TableName: config.books, IndexName: 'titleKey-createdAt', KeyConditionExpression: 'titleKey = :key', ExpressionAttributeValues: { ':key': wish.titleKey }, ExclusiveStartKey: cursor })); }
    catch (error) {
      // CloudFormation can finish before an added GSI completes backfill. Keep
      // the wish saved and let the next refresh repair matches once ready.
      if ((error as Error).name === 'ValidationException' && /backfilling global secondary index/i.test((error as Error).message)) return;
      throw error;
    }
    for (const book of result.Items ?? []) await recordMatch(db, config, wish, book);
    cursor = result.LastEvaluatedKey;
  } while (cursor);
}
export async function matchBook(db: DynamoDBDocumentClient, config: DiscoveryConfig, book: Record<string, any>) {
  if (book.status !== 'AVAILABLE' || book.waitlistOffer || book.waitlistPending || book.campusId !== config.campusId) return;
  let cursor: Record<string, any> | undefined;
  do {
    const result = await db.send(new QueryCommand({ TableName: config.wishes, IndexName: 'titleKey-createdAt', KeyConditionExpression: 'titleKey = :key', ExpressionAttributeValues: { ':key': bookTitleKey(config.campusId, book.title) }, ExclusiveStartKey: cursor }));
    for (const wish of result.Items ?? []) await recordMatch(db, config, wish as Wish, book);
    cursor = result.LastEvaluatedKey;
  } while (cursor);
}

export async function handleWishes(event: APIGatewayProxyEventV2WithJWTAuthorizer, body: unknown, userId: string, db: DynamoDBDocumentClient, config: DiscoveryConfig) {
  const route = event.routeKey;
  const read = async (table: string, key: Record<string, string>) => (await db.send(new GetCommand({ TableName: table, Key: key, ConsistentRead: true }))).Item;
  if (route === 'POST /wishes') {
    const input = inputSchema.parse(body);
    const profile = await read(config.users, { userId });
    if (!profile || profile.campusId !== config.campusId) throw new LoanError(409, 'Complete your campus profile first.');
    const location = locationSchema.parse(profile.location);
    const wishId = hash(`${JSON.stringify(locationKeys(config.campusId, location))}:${userId}:${normalizeBookText(input.title)}:${normalizeBookText(input.author ?? '')}`);
    const existing = await read(config.wishes, { wishId });
    if (existing) {
      if (existing.status === 'CLOSED') throw new LoanError(409, 'This wish is closed. Reopen it from My wishlist.');
      await matchWish(db, config, existing as Wish); return { statusCode: 200, data: { wish: existing } };
    }
    const wish: Wish = { ...input, location, ...locationKeys(config.campusId, location), wishId, userId, displayName: profile.displayName, campusId: config.campusId, titleKey: bookTitleKey(config.campusId, input.title), status: 'OPEN', createdAt: new Date().toISOString() };
    try { await db.send(new PutCommand({ TableName: config.wishes, Item: wish, ConditionExpression: 'attribute_not_exists(wishId)' })); }
    catch (error) { if ((error as Error).name === 'ConditionalCheckFailedException') throw new LoanError(409, 'This wish was already posted. Refresh your wishlist.'); throw error; }
    await matchWish(db, config, wish);
    return { statusCode: 201, data: { wish } };
  }
  if (['GET /wishes', 'GET /me/wishes', 'GET /me/notifications'].includes(route)) {
    const inbox = route === 'GET /me/notifications'; const mine = route !== 'GET /wishes';
    const params = event.queryStringParameters ?? {};
    const scope = !mine ? browseSchema.parse({ state: params.state, city: params.city, area: params.area }) : undefined;
    const field = mine ? 'userId' : 'stateKey';
    const value = mine ? userId : locationKeys(config.campusId, { state: scope!.state, city: scope!.city ?? '' }).stateKey;
    let cursor: Record<string, string> | undefined;
    try {
      cursor = decodeCursor(event.queryStringParameters?.cursor);
      const key = inbox ? 'notificationId' : 'wishId';
      if (cursor && (cursor[field] !== value || !cursor[key] || !cursor.createdAt || Object.keys(cursor).some(k => ![key, field, 'createdAt'].includes(k)))) throw new Error();
    } catch { throw new LoanError(400, 'Invalid page cursor.'); }
    const result = await db.send(new QueryCommand({ TableName: inbox ? config.notifications : config.wishes, IndexName: `${field}-createdAt`, KeyConditionExpression: '#field = :key', ExpressionAttributeNames: { '#field': field }, ExpressionAttributeValues: { ':key': value, ...(scope?.city ? { ':city': locationPart(scope.city) } : {}), ...(scope?.area ? { ':area': locationPart(scope.area) } : {}) }, ...(scope?.city ? { FilterExpression: 'cityKey = :city' + (scope.area ? ' AND areaKey = :area' : '') } : {}), ScanIndexForward: false, Limit: 24, ExclusiveStartKey: cursor }));
    const rows = (result.Items ?? []).filter(row => row.campusId === config.campusId);
    if (inbox) {
      // Check current state; notifications never promise a reservation.
      const keys = [...new Set(rows.map(row => row.copyId))].map(copyId => ({ copyId }));
      const wishKeys = [...new Set(rows.map(row => row.wishId))].map(wishId => ({ wishId }));
      const current = keys.length ? await db.send(new BatchGetCommand({ RequestItems: { [config.books]: { Keys: keys, ConsistentRead: true }, [config.wishes]: { Keys: wishKeys, ConsistentRead: true } } })) : undefined;
      if (Object.keys(current?.UnprocessedKeys ?? {}).length) throw new LoanError(503, 'Matches are loading. Please refresh in a moment.');
      const available = new Set((current?.Responses?.[config.books] ?? []).filter(book => book.campusId === config.campusId && book.status === 'AVAILABLE' && !book.waitlistOffer && !book.waitlistPending && book.availableUntil >= campusToday()).map(book => book.copyId));
      const open = new Set((current?.Responses?.[config.wishes] ?? []).filter(wish => wish.userId === userId && wish.campusId === config.campusId && wish.status === 'OPEN').map(wish => wish.wishId));
      return { statusCode: 200, data: { notifications: rows.map(row => { const wish = current?.Responses?.[config.wishes]?.find(item => item.wishId === row.wishId); const book = current?.Responses?.[config.books]?.find(item => item.copyId === row.copyId); return { ...row, available: available.has(row.copyId) && !!wish && !!book && wishMatches(wish as Wish, book as any, campusToday()), wishOpen: open.has(row.wishId) }; }), nextCursor: encodeCursor(result.LastEvaluatedKey) } };
    }
    if (mine) for (const wish of rows) await matchWish(db, config, wish as Wish); // repairs GSI/stream races on refresh
    return { statusCode: 200, data: { wishes: mine ? rows : rows.filter(wish => wish.status === 'OPEN'), nextCursor: encodeCursor(result.LastEvaluatedKey) } };
  }
  if (['POST /wishes/{wishId}/close', 'POST /wishes/{wishId}/reopen'].includes(route)) {
    const wishId = event.pathParameters?.wishId ?? '';
    const wish = await read(config.wishes, { wishId });
    if (!wish || wish.userId !== userId || wish.campusId !== config.campusId) throw new LoanError(404, 'Wish not found.');
    const closed = route.endsWith('/close');
    await db.send(new UpdateCommand({ TableName: config.wishes, Key: { wishId }, UpdateExpression: closed ? 'SET #status = :status, closedAt = :now' : 'SET #status = :status REMOVE closedAt', ConditionExpression: 'userId = :user AND campusId = :campus', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':status': closed ? 'CLOSED' : 'OPEN', ...(closed ? { ':now': new Date().toISOString() } : {}), ':user': userId, ':campus': config.campusId } }));
    const updated = { ...wish, status: closed ? 'CLOSED' : 'OPEN', closedAt: closed ? new Date().toISOString() : undefined } as Wish;
    if (!closed) await matchWish(db, config, updated);
    return { statusCode: 200, data: { wish: updated } };
  }
  if (route === 'POST /notifications/{notificationId}/read') {
    const notificationId = event.pathParameters?.notificationId ?? '';
    const notification = await read(config.notifications, { notificationId });
    if (!notification || notification.userId !== userId || notification.campusId !== config.campusId) throw new LoanError(404, 'Notification not found.');
    await db.send(new UpdateCommand({ TableName: config.notifications, Key: { notificationId }, UpdateExpression: 'SET readAt = if_not_exists(readAt, :now)', ConditionExpression: 'userId = :user AND campusId = :campus', ExpressionAttributeValues: { ':user': userId, ':campus': config.campusId, ':now': new Date().toISOString() } }));
    return { statusCode: 200, data: { ok: true } };
  }
  return undefined;
}
