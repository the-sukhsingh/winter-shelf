import { copyAvailable } from './waitlist.js';
import { createHash } from 'node:crypto';
import { BatchGetCommand, QueryCommand, UpdateCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { alertCurrent, type AlertKind, type LoanAlert } from '../../shared/notification-rules.js';
import type { Loan } from '../../shared/loan-rules.js';
import { decodeCursor, encodeCursor } from './validation.js';
import { LoanError } from './pickup.js';
export function alertRecord(loan: Loan, kind: AlertKind, userId: string, eventKey: string, stamp: string, actorId?: string) {
  return { notificationId: createHash('sha256').update(`${loan.loanId}:${kind}:${eventKey}:${userId}`).digest('hex'), userId, campusId: loan.campusId,
    loanId: loan.loanId, copyId: loan.copyId, title: loan.titleSnapshot, kind, createdAt: stamp, dueDate: loan.dueDate,
    ...(kind.startsWith('EXTENSION_') ? { extensionVersion: loan.extensionVersion, extensionRequestId: loan.extension?.requestId, requestedDueDate: loan.extension?.requestedDueDate } : {}),
    ...(actorId ? { actorName: actorId === loan.ownerId ? loan.ownerName : loan.borrowerName } : {}),
    ...(['PICKUP_PROPOSED', 'PICKUP_CONFIRMED', 'PICKUP_REMINDER'].includes(kind) ? { planVersion: loan.pickupPlanVersion ?? 0, meetingAt: loan.pickupPlan?.at, meetingLocation: loan.pickupPlan?.location } : {}),
  };
}
export function loanNotificationWrites(table: string | undefined, loan: Loan, kind: AlertKind, actorId: string, eventKey: string, stamp: string) {
  if (!table) return [];
  const recipient = actorId === loan.ownerId ? loan.borrowerId : loan.ownerId;
  return [{ Put: { TableName: table, Item: alertRecord(loan, kind, recipient, eventKey, stamp, actorId), ConditionExpression: 'attribute_not_exists(notificationId)' } }];
}
export async function handleAlerts(event: APIGatewayProxyEventV2WithJWTAuthorizer, userId: string, db: DynamoDBDocumentClient, config: { alerts: string; loans: string; campusId: string; books?: string; waitlist?: string }) {
  if (event.routeKey === 'POST /alerts/{notificationId}/read') {
    try { await db.send(new UpdateCommand({ TableName: config.alerts, Key: { notificationId: event.pathParameters?.notificationId ?? '' }, UpdateExpression: 'SET readAt = if_not_exists(readAt, :now)', ConditionExpression: 'userId = :user AND campusId = :campus', ExpressionAttributeValues: { ':now': new Date().toISOString(), ':user': userId, ':campus': config.campusId } })); }
    catch (error) { if ((error as Error).name === 'ConditionalCheckFailedException') throw new LoanError(404, 'Notification not found.'); throw error; }
    return { statusCode: 200, data: { read: true } };
  }
  let cursor: Record<string, string> | undefined;
  try { cursor = decodeCursor(event.queryStringParameters?.cursor); if (cursor && (cursor.userId !== userId || !cursor.notificationId || !cursor.createdAt || Object.keys(cursor).some(k => !['notificationId', 'userId', 'createdAt'].includes(k)))) throw new Error(); }
  catch { throw new LoanError(400, 'Invalid page cursor.'); }
  const result = await db.send(new QueryCommand({ TableName: config.alerts, IndexName: 'userId-createdAt', KeyConditionExpression: 'userId = :user', ExpressionAttributeValues: { ':user': userId }, ScanIndexForward: false, Limit: 24, ExclusiveStartKey: cursor }));
  const items = (result.Items ?? []).filter(item => item.campusId === config.campusId);
  const loanIds = [...new Set(items.filter(item => typeof item.loanId === 'string').map(item => item.loanId as string))];
  const found = new Map<string, Loan>();
  let keys = loanIds.map(loanId => ({ loanId }));
  for (let attempt = 0; keys.length && attempt < 4; attempt++) {
    const batch = await db.send(new BatchGetCommand({ RequestItems: { [config.loans]: { Keys: keys, ConsistentRead: true } } }));
    for (const loan of batch.Responses?.[config.loans] ?? []) found.set(loan.loanId, loan as Loan);
    keys = (batch.UnprocessedKeys?.[config.loans]?.Keys ?? []) as typeof keys;
  }
  if (keys.length) throw new Error('Loan lookup incomplete');
  const waitlistState = new Map<string, { available: boolean; current: boolean }>();
  if (config.books && config.waitlist) for (const item of items.filter(row => ['WAITLIST_AVAILABLE', 'WAITLIST_OFFER', 'WAITLIST_OFFER_EXPIRING'].includes(row.kind))) {
    const batch = await db.send(new BatchGetCommand({ RequestItems: { [config.books]: { Keys: [{ copyId: item.copyId }], ConsistentRead: true }, [config.waitlist]: { Keys: [{ copyId: item.copyId, userId }], ConsistentRead: true } } }));
    if (Object.values(batch.UnprocessedKeys ?? {}).some(value => value.Keys?.length)) throw new Error('Waitlist availability lookup incomplete');
    const book = batch.Responses?.[config.books]?.[0], member = batch.Responses?.[config.waitlist]?.[0];
    const offer = book?.waitlistOffer; const ownsOffer = offer?.userId === userId && offer?.joinId === item.joinId;
    const activeOffer = ownsOffer && offer.state === 'OFFERED' && offer.offerId === item.offerId && offer.expiresAt > new Date().toISOString();
    const available = copyAvailable(book, config.campusId) && !book?.waitlistPending && (!offer || activeOffer);
    waitlistState.set(item.notificationId, { available, current: ['WAITLIST_OFFER','WAITLIST_OFFER_EXPIRING'].includes(item.kind) && (item.kind !== 'WAITLIST_OFFER_EXPIRING' || item.offerExpiresAt === offer?.expiresAt) && !!activeOffer && available && book?.availabilityId === item.availabilityId && member?.joinId === item.joinId && member?.campusId === config.campusId });
  }
  const alerts: LoanAlert[] = items.map(item => {
    if (['WAITLIST_AVAILABLE', 'WAITLIST_OFFER', 'WAITLIST_OFFER_EXPIRING'].includes(item.kind)) { const state = waitlistState.get(item.notificationId); return { notificationId: item.notificationId, copyId: item.copyId, title: item.title, kind: item.kind, createdAt: item.createdAt, dueDate: '', readAt: item.readAt, offerId: item.offerId, offerExpiresAt: item.offerExpiresAt, availabilityId: item.availabilityId, joinId: item.joinId, current: state?.current ?? false, copyAvailable: state?.available ?? false, requestAvailable: false }; }
    const loan = found.get(item.loanId); const available = !!loan && loan.campusId === config.campusId && [loan.ownerId, loan.borrowerId].includes(userId);
    return { notificationId: item.notificationId, loanId: item.loanId, copyId: item.copyId, title: item.title, kind: item.kind, createdAt: item.createdAt, dueDate: item.dueDate, actorName: item.actorName, planVersion: item.planVersion, meetingAt: item.meetingAt, meetingLocation: item.meetingLocation, readAt: item.readAt, extensionVersion: item.extensionVersion, extensionRequestId: item.extensionRequestId, requestedDueDate: item.requestedDueDate, current: available && alertCurrent(item as LoanAlert, loan!), requestAvailable: available };
  });
  return { statusCode: 200, data: { alerts, nextCursor: encodeCursor(result.LastEvaluatedKey) } };
}
