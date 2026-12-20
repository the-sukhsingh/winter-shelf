import { GetCommand, TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { campusToday } from '../../shared/loan-rules.js';
import { copyAvailable } from './waitlist.js';
import { conditionalConflict } from './waitlist-offers.js';

export const OFFER_REMINDER_LEAD_MS = 3600000;
export async function remindOffer(db: DynamoDBDocumentClient, config: { books: string; waitlist: string; alerts: string; campusId: string }, copyId: string, offerId: string) {
  const book = (await db.send(new GetCommand({ TableName: config.books, Key: { copyId }, ConsistentRead: true }))).Item;
  const offer = book?.waitlistOffer, now = new Date(), stamp = now.toISOString();
  if (!copyAvailable(book, config.campusId) || book?.waitlistPending || offer?.offerId !== offerId || offer.state !== 'OFFERED' || offer.expiresAt <= stamp || Date.parse(offer.expiresAt) - now.getTime() > OFFER_REMINDER_LEAD_MS) return;
  try {
    await db.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: config.books, Key: { copyId }, ConditionExpression: 'campusId = :campus AND #status = :available AND attribute_not_exists(activeLoanId) AND attribute_not_exists(waitlistPending) AND availableFrom <= :today AND availableUntil >= :today AND availabilityId = :cycle AND waitlistOffer.offerId = :offer AND waitlistOffer.userId = :user AND waitlistOffer.joinId = :join AND waitlistOffer.#state = :offered AND waitlistOffer.expiresAt = :expires AND waitlistOffer.expiresAt > :now', ExpressionAttributeNames: { '#status': 'status', '#state': 'state' }, ExpressionAttributeValues: { ':campus': config.campusId, ':available': 'AVAILABLE', ':today': campusToday(now), ':cycle': offer.availabilityId, ':offer': offerId, ':user': offer.userId, ':join': offer.joinId, ':offered': 'OFFERED', ':expires': offer.expiresAt, ':now': stamp } } },
      { ConditionCheck: { TableName: config.waitlist, Key: { copyId, userId: offer.userId }, ConditionExpression: 'campusId = :campus AND joinId = :join', ExpressionAttributeValues: { ':campus': config.campusId, ':join': offer.joinId } } },
      { Put: { TableName: config.alerts, Item: { notificationId: `offer-reminder-${offerId}`, userId: offer.userId, campusId: config.campusId, copyId, title: book!.title, kind: 'WAITLIST_OFFER_EXPIRING', availabilityId: offer.availabilityId, joinId: offer.joinId, offerId, offerExpiresAt: offer.expiresAt, createdAt: stamp }, ConditionExpression: 'attribute_not_exists(notificationId)' } },
    ] }));
  } catch (error) {
    // Conditional failures mean the offer changed or this reminder was delivered already.
    const reasons = (error as { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
    if (conditionalConflict(error) && reasons?.some(reason => reason.Code === 'ConditionalCheckFailed') && !reasons.some(reason => reason.Code && !['None', 'ConditionalCheckFailed'].includes(reason.Code))) return;
    throw error;
  }
}
