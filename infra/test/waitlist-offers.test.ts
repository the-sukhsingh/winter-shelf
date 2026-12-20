import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BatchGetCommand, GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { OFFER_LIFETIME_MS, offerDeadline, readerOffer, type StoredWaitlistOffer } from '../../shared/waitlist-rules.js';
import { reconcileOffers } from '../functions/waitlist-offers.js';
import { offerExpirySchema } from '../functions/waitlist-stream.js';
import { handleLoans } from '../functions/loans.js';
import { handleAlerts } from '../functions/alerts.js';
import { handleWaitlist } from '../functions/waitlist.js';
const config={books:'books',loans:'loans',users:'users',waitlist:'waitlist',alerts:'alerts',campusId:'campus'};
const copyId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',offerId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const now=new Date('2026-12-19T06:00:00.000Z');
const book={copyId,campusId:'campus',ownerId:'owner',ownerName:'Owner',title:'Winter book',pickupLocation:'Library',status:'AVAILABLE',availabilityId:'cycle',waitlistPending:true,waitlistRevision:2,availableFrom:'2026-12-19',availableUntil:'2026-12-30'};
const head={copyId,userId:'first',campusId:'campus',joinId:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',joinedAt:'2026-12-19T04:00:00Z'};
const second={...head,userId:'second',joinId:'second-join',joinedAt:'2026-12-19T05:00:00Z'};
const offer:StoredWaitlistOffer={offerId,userId:'first',joinId:head.joinId,availabilityId:'cycle',offeredAt:now.toISOString(),expiresAt:'2026-12-20T06:00:00.000Z',state:'OFFERED'};
const claimedBook={...book,waitlistPending:undefined,waitlistOffer:{...offer,state:'CLAIMED',loanId:'cccccccc-cccc-4ccc-8ccc-cccccccccccc'}};
const input={loanId:claimedBook.waitlistOffer.loanId,copyId,pickupDate:'2026-12-19',dueDate:'2026-12-22',offerId};
const loan={...input,offerId:undefined,waitlistOfferId:offerId,ownerId:'owner',borrowerId:'first',ownerName:'Owner',borrowerName:'First',campusId:'campus',titleSnapshot:'Winter book',pickupLocation:'Library',status:'REQUESTED',createdAt:now.toISOString()};
const event=(routeKey:string)=>({routeKey,pathParameters:{loanId:input.loanId,copyId}} as any);
const dbWith=(send:any)=>({send} as any);
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(now);});afterEach(()=>vi.useRealTimers());
describe('timed FIFO offers',()=>{
  it('gives a full 24 hours, bounded by the copy availability end in IST',()=>{
    expect(Date.parse(offerDeadline(book.availableUntil,now))-now.getTime()).toBe(OFFER_LIFETIME_MS);
    expect(offerDeadline('2026-12-19',now)).toBe('2026-12-19T18:29:59.999Z');
  });
  it('atomically offers only the earliest reader and creates only that private alert',async()=>{
    const send=vi.fn().mockResolvedValueOnce({Item:book}).mockResolvedValueOnce({Items:[head,second]}).mockResolvedValueOnce({Item:{campusId:'campus'}}).mockResolvedValue({});const schedule=vi.fn().mockResolvedValue(undefined);
    await reconcileOffers(dbWith(send),config,copyId,schedule);
    const writes=send.mock.calls[3][0].input.TransactItems;expect(writes[0].Update.ExpressionAttributeValues[':offer']).toMatchObject({userId:'first',expiresAt:offer.expiresAt,state:'OFFERED'});
    expect(writes[0].Update.ConditionExpression).toContain('waitlistRevision = :revision');expect(writes[1].ConditionCheck.Key.userId).toBe('first');expect(writes[2].Put.Item).toMatchObject({userId:'first',kind:'WAITLIST_OFFER'});expect(schedule).toHaveBeenCalledTimes(1);
  });
  it('reconciles an existing offer without extending its deadline or resetting notification reads',async()=>{
    const send=vi.fn().mockResolvedValueOnce({Item:{...book,waitlistOffer:offer}}).mockResolvedValueOnce({Item:head});const schedule=vi.fn().mockResolvedValue(undefined);
    await reconcileOffers(dbWith(send),config,copyId,schedule);expect(schedule).toHaveBeenCalledWith(offer);expect(send).toHaveBeenCalledTimes(2);
  });
  it('expires the old head and gives the next reader a new 24-hour window',async()=>{
    const expired={...offer,expiresAt:now.toISOString()};const send=vi.fn().mockResolvedValueOnce({Item:{...book,waitlistOffer:expired}}).mockResolvedValueOnce({Item:head}).mockResolvedValueOnce({}).mockResolvedValueOnce({Item:{...book,waitlistRevision:3}}).mockResolvedValueOnce({Items:[second]}).mockResolvedValueOnce({Item:{campusId:'campus'}}).mockResolvedValueOnce({});
    const schedule=vi.fn().mockResolvedValue(undefined);await reconcileOffers(dbWith(send),config,copyId,schedule,offerId);
    const expiry=send.mock.calls[2][0].input.TransactItems;expect(expiry[0].Update.ConditionExpression).toContain('waitlistOffer.expiresAt = :expires');expect(expiry[1].Delete.Key.userId).toBe('first');expect(schedule.mock.calls[0][0]).toMatchObject({userId:'second',expiresAt:offer.expiresAt});
  });
  it('a stale scheduled event cannot expire a newer offer, and a claimed offer stays held',async()=>{
    for(const snapshot of [{...book,waitlistOffer:{...offer,offerId:'new-offer'}},claimedBook]){const send=vi.fn().mockResolvedValue({Item:snapshot});await reconcileOffers(dbWith(send),config,copyId,undefined,offerId);expect(send).toHaveBeenCalledTimes(1);}
  });
  it('clears the empty-queue barrier using its observed revision',async()=>{
    const send=vi.fn().mockResolvedValueOnce({Item:book}).mockResolvedValueOnce({Items:[]}).mockResolvedValue({});await reconcileOffers(dbWith(send),config,copyId);
    expect(send.mock.calls[2][0].input.TransactItems[0].Update).toMatchObject({UpdateExpression:'REMOVE waitlistPending',ExpressionAttributeValues:{':revision':2}});expect(send.mock.calls[2][0].input.TransactItems[0].Update.ConditionExpression).toContain('waitlistRevision = :revision');
  });
  it('validates expiry input without accepting caller-supplied clocks or readers',()=>{expect(offerExpirySchema.safeParse({copyId,offerId}).success).toBe(true);for(const body of [{copyId,offerId,userId:'first'},{copyId,offerId,now:'2099-01-01'},{copyId,offerId:'bad'}])expect(offerExpirySchema.safeParse(body).success).toBe(false);});
  it('projects offer details only to their own reader and derives expiry on the server clock',()=>{
    expect(readerOffer({waitlistOffer:offer},'second')).toBeUndefined();expect(readerOffer({waitlistOffer:offer},'first','wrong-join')).toBeUndefined();expect(readerOffer({waitlistOffer:offer},'first',head.joinId,new Date(offer.expiresAt))?.state).toBe('EXPIRED');
    expect(readerOffer({waitlistOffer:offer},'first')).not.toHaveProperty('userId');
  });
});
describe('exclusive claims and decisions',()=>{
  function requestDb(snapshot:any={...book,waitlistPending:undefined,waitlistOffer:offer}){
    const send=vi.fn(async(command:any):Promise<any>=>{if(command instanceof GetCommand)return {Item:command.input.TableName==='books'?snapshot:command.input.TableName==='users'?{displayName:'First',campusId:'campus'}:undefined};return {};});return {send,db:dbWith(send)};
  }
  it('claims with borrowing dates in the same transaction as the pending loan and owner notification',async()=>{
    const {send,db}=requestDb();expect((await handleLoans(event('POST /loans'),input,'first',db,config))?.statusCode).toBe(201);
    const writes=send.mock.calls.find(([command])=>command instanceof TransactWriteCommand)![0].input.TransactItems;expect(writes[0].Update.UpdateExpression).toContain('waitlistOffer.#state = :claimed');expect(writes[0].Update.ConditionExpression).toContain('waitlistOffer.expiresAt > :now');expect(writes[1].ConditionCheck.ExpressionAttributeValues[':join']).toBe(head.joinId);expect(writes[2].Put.Item).toMatchObject({waitlistOfferId:offerId,status:'REQUESTED'});
  });
  it.each([['second',input],['first',{...input,offerId:undefined}],['first',{...input,offerId:'dddddddd-dddd-4ddd-8ddd-dddddddddddd'}]] as const)('blocks an unauthorized or stale claim %#',async(user,body)=>{const {db,send}=requestDb();await expect(handleLoans(event('POST /loans'),body,user,db,config)).rejects.toMatchObject({statusCode:409});expect(send.mock.calls.some(([command])=>command instanceof TransactWriteCommand)).toBe(false);});
  it('rejects claiming at the exact expiry boundary and after a different claim won',async()=>{
    for(const snapshot of [{...book,waitlistPending:undefined,waitlistOffer:{...offer,expiresAt:now.toISOString()}},claimedBook]){const {db}=requestDb(snapshot);await expect(handleLoans(event('POST /loans'),input,'first',db,{...config,alerts:undefined})).rejects.toMatchObject({statusCode:409});}
  });
  it('replays an already-created claim without touching a newer reservation',async()=>{
    const send=vi.fn().mockResolvedValue({Item:loan});expect((await handleLoans(event('POST /loans'),input,'first',dbWith(send),config))?.statusCode).toBe(200);expect(send).toHaveBeenCalledTimes(1);
  });
  it('approval checks the matching claim before removing the hold and reserving the copy',async()=>{
    const send=vi.fn().mockResolvedValueOnce({Item:loan}).mockResolvedValueOnce({Item:claimedBook}).mockResolvedValueOnce({Item:claimedBook}).mockResolvedValue({});
    await handleLoans(event('POST /loans/{loanId}/approve'),{},'owner',dbWith(send),config);const writes=send.mock.calls[3][0].input.TransactItems;expect(writes[1].Update.UpdateExpression).toContain('REMOVE waitlistOffer');expect(writes[1].Update.ConditionExpression).toContain('waitlistOffer.loanId = :loan');expect(writes[2].Delete.Key.userId).toBe('first');
  });
  it('an ordinary pending request cannot bypass a current offer during approval',async()=>{
    const ordinary={...loan,waitlistOfferId:undefined};const send=vi.fn().mockResolvedValueOnce({Item:ordinary}).mockResolvedValueOnce({Item:{...book,waitlistPending:undefined,waitlistOffer:offer}}).mockResolvedValue({});
    await handleLoans(event('POST /loans/{loanId}/approve'),{},'owner',dbWith(send),config);const writes=send.mock.calls[2][0].input.TransactItems;expect(writes[1].Update.ConditionExpression).toContain('attribute_not_exists(waitlistOffer)');
  });
  it.each(['decline','cancel'])('releases a claimed hold on %s and advances the queue atomically',async action=>{
    const send=vi.fn().mockResolvedValueOnce({Item:loan}).mockResolvedValueOnce({Item:claimedBook}).mockResolvedValue({});await handleLoans(event(`POST /loans/{loanId}/${action}`),{},action==='cancel'?'first':'owner',dbWith(send),config);
    const writes=send.mock.calls[2][0].input.TransactItems;expect(writes[1].Update.UpdateExpression).toContain('SET waitlistPending = :pending REMOVE waitlistOffer');expect(writes[1].Update.ConditionExpression).toContain('waitlistOffer.loanId = :loan');expect(writes[2].Delete.ExpressionAttributeValues[':join']).toBe(head.joinId);
  });
  it('does not allow leaving a claimed membership instead of cancelling its loan',async()=>{
    const send=vi.fn().mockResolvedValueOnce({Item:head}).mockResolvedValueOnce({Item:claimedBook});await expect(handleWaitlist(event('POST /books/{copyId}/waitlist/leave'),{joinId:'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'},'first',dbWith(send),config)).rejects.toMatchObject({statusCode:409});
  });
  it.each(['WAITLIST_OFFER','WAITLIST_OFFER_EXPIRING'])('deactivates %s alerts for other readers, expired windows and claimed holds',async(kind)=>{
    for(const [snapshot,user,current] of [[{...book,waitlistOffer:offer,waitlistPending:undefined},'first',true],[claimedBook,'first',false],[{...book,waitlistOffer:offer},'second',false]] as const){const send=vi.fn(async(command:any):Promise<any>=>command instanceof QueryCommand?{Items:[{notificationId:'notice',kind,offerExpiresAt:offer.expiresAt,campusId:'campus',copyId,title:'Winter book',availabilityId:'cycle',joinId:head.joinId,offerId,createdAt:now.toISOString()}]}:command instanceof BatchGetCommand?{Responses:{books:[snapshot],waitlist:[head]}}:{});const response=await handleAlerts(event('GET /me/alerts'),user,dbWith(send),config);expect(response.data.alerts![0].current).toBe(current);expect(response.data.alerts![0]).not.toHaveProperty('userId');}
  });
});
