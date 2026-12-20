import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { remindOffer } from '../functions/offer-reminders.js';
import { offerExpirySchema, reminderScheduleAt } from '../functions/waitlist-stream.js';
const now = new Date('2026-12-19T06:00:00Z');
const config = { books:'books',waitlist:'waitlist',alerts:'alerts',campusId:'campus' };
const offer = { offerId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',userId:'reader',joinId:'join',availabilityId:'cycle',offeredAt:'2026-12-18T07:00:00Z',expiresAt:'2026-12-19T07:00:00Z',state:'OFFERED' as const };
const book = {copyId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',title:'Winter',campusId:'campus',status:'AVAILABLE',availableFrom:'2026-12-18',availableUntil:'2026-12-30',availabilityId:'cycle',waitlistOffer:offer};
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(now);});afterEach(()=>vi.useRealTimers());
describe('offer-expiry reminders',()=>{
  it('schedules one hour ahead of expiry, catches up late offers and skips windows too short to deliver',()=>{
    expect(reminderScheduleAt({...offer,expiresAt:'2026-12-20T06:00:00Z'})).toBe('2026-12-20T05:00:00');
    expect(reminderScheduleAt(offer)).toBe('2026-12-19T06:02:00');
    expect(reminderScheduleAt({...offer,expiresAt:'2026-12-19T06:01:00Z'})).toBeUndefined();
  });
  it('preserves old expiry payloads and strictly validates reminder callbacks',()=>{
    expect(offerExpirySchema.parse({copyId:book.copyId,offerId:offer.offerId}).kind).toBe('EXPIRE');
    expect(offerExpirySchema.parse({copyId:book.copyId,offerId:offer.offerId,kind:'REMINDER'}).kind).toBe('REMINDER');
    expect(offerExpirySchema.safeParse({copyId:book.copyId,offerId:offer.offerId,kind:'REMINDER',now:now.toISOString()}).success).toBe(false);
  });
  it('writes only the offer recipient with atomic offer, deadline and membership guards',async()=>{
    const send=vi.fn().mockResolvedValueOnce({Item:book}).mockResolvedValue({});await remindOffer({send} as any,config,book.copyId,offer.offerId);
    const writes=send.mock.calls[1][0].input.TransactItems;
    expect(writes[0].ConditionCheck.ConditionExpression).toContain('waitlistOffer.expiresAt > :now');
    expect(writes[0].ConditionCheck.ExpressionAttributeValues[':expires']).toBe(offer.expiresAt);
    expect(writes[1].ConditionCheck.Key.userId).toBe('reader');
    expect(writes[2].Put.Item).toMatchObject({notificationId:`offer-reminder-${offer.offerId}`,userId:'reader',kind:'WAITLIST_OFFER_EXPIRING'});
    expect(writes[2].Put.ConditionExpression).toBe('attribute_not_exists(notificationId)');
  });
  it.each([undefined,{...book,status:'RESERVED'},{...book,campusId:'other'},{...book,waitlistPending:true},{...book,waitlistOffer:{...offer,state:'CLAIMED'}},{...book,waitlistOffer:{...offer,offerId:'replacement'}},{...book,waitlistOffer:{...offer,expiresAt:now.toISOString()}},{...book,waitlistOffer:{...offer,expiresAt:'2026-12-19T07:00:01Z'}}])('suppresses stale, claimed, expired, premature or unavailable reminders %#',async(snapshot)=>{
    const send=vi.fn().mockResolvedValue({Item:snapshot});await remindOffer({send} as any,config,book.copyId,offer.offerId);expect(send).toHaveBeenCalledTimes(1);
  });
  it('treats duplicate delivery or a changed membership as a no-op, preserving read timestamps',async()=>{
    const send=vi.fn().mockResolvedValueOnce({Item:book}).mockRejectedValueOnce({name:'TransactionCanceledException',CancellationReasons:[{Code:'None'},{Code:'ConditionalCheckFailed'}]});await expect(remindOffer({send} as any,config,book.copyId,offer.offerId)).resolves.toBeUndefined();
  });
  it('propagates transient transaction failures for Lambda retry',async()=>{
    const error={name:'TransactionCanceledException',CancellationReasons:[{Code:'TransactionConflict'}]};const send=vi.fn().mockResolvedValueOnce({Item:book}).mockRejectedValueOnce(error);await expect(remindOffer({send} as any,config,book.copyId,offer.offerId)).rejects.toBe(error);
  });
});
