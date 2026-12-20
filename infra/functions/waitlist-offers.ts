import { randomUUID } from 'node:crypto';
import { GetCommand, DeleteCommand, TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { campusToday } from '../../shared/loan-rules.js';
import { offerDeadline, type StoredWaitlistOffer } from '../../shared/waitlist-rules.js';
import { copyAvailable, copyWaiters } from './waitlist.js';
interface Config { books: string; waitlist: string; alerts: string; users: string; campusId: string }
export function conditionalConflict(error: unknown): boolean { const e = error as { name?: string; CancellationReasons?: { Code?: string }[] }; return e.name === 'TransactionConflictException' || (e.name === 'TransactionCanceledException' && !!e.CancellationReasons?.some(reason => ['ConditionalCheckFailed', 'TransactionConflict'].includes(reason.Code ?? ''))); }
export async function reconcileOffers(db: DynamoDBDocumentClient, config: Config, copyId: string, schedule?: (offer: StoredWaitlistOffer) => Promise<void>, expectedOfferId?: string) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const book = (await db.send(new GetCommand({ TableName: config.books, Key: { copyId }, ConsistentRead: true }))).Item;
    if (!book || book.campusId !== config.campusId || book.status !== 'AVAILABLE' || book.activeLoanId) return;
    const offer = book.waitlistOffer as StoredWaitlistOffer | undefined; const now = new Date(); const stamp = now.toISOString();
    if (expectedOfferId && offer?.offerId !== expectedOfferId) return;
    if (offer?.state === 'CLAIMED') return;
    if (offer) {
      const member = (await db.send(new GetCommand({ TableName: config.waitlist, Key: { copyId, userId: offer.userId }, ConsistentRead: true }))).Item;
      if (offer.expiresAt > stamp && member?.joinId === offer.joinId && member.campusId === config.campusId && copyAvailable(book, config.campusId)) { if (schedule) await schedule(offer); return; }
      try { await db.send(new TransactWriteCommand({ TransactItems: [
        { Update: { TableName: config.books, Key: { copyId }, UpdateExpression: 'SET waitlistPending = :pending REMOVE waitlistOffer ADD waitlistRevision :one', ConditionExpression: '#status = :available AND campusId = :campus AND waitlistOffer.offerId = :offer AND waitlistOffer.#state = :offered AND waitlistOffer.expiresAt = :expires', ExpressionAttributeNames: { '#status': 'status', '#state': 'state' }, ExpressionAttributeValues: { ':one': 1, ':pending': true, ':available': 'AVAILABLE', ':campus': config.campusId, ':offer': offer.offerId, ':expires': offer.expiresAt, ':offered': 'OFFERED' } } },
        { Delete: { TableName: config.waitlist, Key: { copyId, userId: offer.userId }, ConditionExpression: 'attribute_not_exists(copyId) OR joinId = :join', ExpressionAttributeValues: { ':join': offer.joinId } } },
      ] })); expectedOfferId = undefined; attempt--; } catch (error) { if (conditionalConflict(error)) continue; throw error; }
      continue;
    }
    if (!copyAvailable(book, config.campusId) || !book.availabilityId) {
      if (book.waitlistPending) try { await db.send(new TransactWriteCommand({ TransactItems: [{ Update: { TableName: config.books, Key: { copyId }, UpdateExpression: 'REMOVE waitlistPending', ConditionExpression: '#status = :available AND campusId = :campus AND attribute_not_exists(waitlistOffer)', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':available': 'AVAILABLE', ':campus': config.campusId } } }] })); } catch (error) { if (!conditionalConflict(error)) throw error; }
      return;
    }
    const rows = await copyWaiters(db, config.waitlist, copyId, config.campusId); const head = rows[0];
    if (!head) {
      // A return sets this barrier even with no waiters; clear it before ordinary requests resume.
      if (!book.waitlistPending) return;
      try { await db.send(new TransactWriteCommand({ TransactItems: [{ Update: { TableName: config.books, Key: { copyId }, UpdateExpression: 'REMOVE waitlistPending', ConditionExpression: '#status = :available AND availabilityId = :cycle AND campusId = :campus AND attribute_not_exists(waitlistOffer) AND (attribute_not_exists(waitlistRevision) OR waitlistRevision = :revision)', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':revision': book.waitlistRevision ?? 0, ':available': 'AVAILABLE', ':cycle': book.availabilityId, ':campus': config.campusId } } }] })); return; } catch (error) { if (conditionalConflict(error)) continue; throw error; }
    }
    const profile = (await db.send(new GetCommand({ TableName: config.users, Key: { userId: head.userId }, ConsistentRead: true }))).Item;
    if (head.userId === book.ownerId || !profile || profile.campusId !== config.campusId) {
      try { await db.send(new DeleteCommand({ TableName: config.waitlist, Key: { copyId, userId: head.userId }, ConditionExpression: 'joinId = :join', ExpressionAttributeValues: { ':join': head.joinId } })); attempt--; } catch (error) { if ((error as Error).name !== 'ConditionalCheckFailedException') throw error; } continue;
    }
    const next: StoredWaitlistOffer = { offerId: randomUUID(), userId: head.userId, joinId: head.joinId, availabilityId: book.availabilityId, offeredAt: stamp, expiresAt: offerDeadline(book.availableUntil, now), state: 'OFFERED' };
    try { await db.send(new TransactWriteCommand({ TransactItems: [
      { Update: { TableName: config.books, Key: { copyId }, UpdateExpression: 'SET waitlistOffer = :offer REMOVE waitlistPending', ConditionExpression: '#status = :available AND attribute_not_exists(activeLoanId) AND attribute_not_exists(waitlistOffer) AND availabilityId = :cycle AND campusId = :campus AND availableUntil >= :today AND (attribute_not_exists(waitlistRevision) OR waitlistRevision = :revision)', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':revision': book.waitlistRevision ?? 0, ':offer': next, ':available': 'AVAILABLE', ':cycle': book.availabilityId, ':campus': config.campusId, ':today': campusToday(now) } } },
      { ConditionCheck: { TableName: config.waitlist, Key: { copyId, userId: head.userId }, ConditionExpression: 'joinId = :join AND campusId = :campus', ExpressionAttributeValues: { ':join': head.joinId, ':campus': config.campusId } } },
      { Put: { TableName: config.alerts, Item: { notificationId: `offer-${next.offerId}`, userId: head.userId, campusId: config.campusId, copyId, title: book.title, kind: 'WAITLIST_OFFER', availabilityId: book.availabilityId, joinId: head.joinId, offerId: next.offerId, offerExpiresAt: next.expiresAt, createdAt: stamp }, ConditionExpression: 'attribute_not_exists(notificationId)' } },
    ] })); if (schedule) await schedule(next); return; } catch (error) { if (conditionalConflict(error)) continue; throw error; }
  }
  throw new Error('Waitlist changed repeatedly; retry reconciliation.');
}
