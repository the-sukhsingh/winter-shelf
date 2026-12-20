import { notificationAwareClient } from './notification-preferences.js';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SchedulerClient, CreateScheduleCommand, UpdateScheduleCommand } from '@aws-sdk/client-scheduler';
import type { Context, DynamoDBStreamEvent } from 'aws-lambda';
import { z } from 'zod';
import { remindOffer, OFFER_REMINDER_LEAD_MS } from './offer-reminders.js';
import { reconcileOffers } from './waitlist-offers.js';
import type { StoredWaitlistOffer } from '../../shared/waitlist-rules.js';
const db = notificationAwareClient(DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } }), {users:process.env.USERS_TABLE!,campusId:process.env.CAMPUS_ID!,alerts:process.env.ALERTS_TABLE,matches:process.env.NOTIFICATIONS_TABLE}); const scheduler = new SchedulerClient({});
export const offerExpirySchema = z.object({copyId:z.uuid(),offerId:z.uuid(),kind:z.enum(['EXPIRE','REMINDER']).default('EXPIRE')}).strict();
export const offerScheduleName = (offerId:string) => `ws-offer-${offerId}`;
export const offerReminderScheduleName = (offerId:string) => `ws-offer-reminder-${offerId}`;
export function reminderScheduleAt(offer:StoredWaitlistOffer, now=Date.now()) {
  const at=Math.ceil(Math.max(Date.parse(offer.expiresAt)-OFFER_REMINDER_LEAD_MS,now+90000)/60000)*60000;
  return at<Date.parse(offer.expiresAt) ? new Date(at).toISOString().slice(0,19) : undefined;
}
export async function scheduleExpiry(copyId:string, offer:StoredWaitlistOffer, targetArn:string) {
  const at = new Date(Math.ceil(Date.parse(offer.expiresAt)/60000)*60000).toISOString().slice(0,19);
  const input = {Name:offerScheduleName(offer.offerId),GroupName:process.env.OFFER_SCHEDULE_GROUP!,ScheduleExpression:`at(${at})`,ScheduleExpressionTimezone:'UTC',FlexibleTimeWindow:{Mode:'OFF' as const},ActionAfterCompletion:'DELETE' as const,Target:{Arn:targetArn,RoleArn:process.env.OFFER_SCHEDULER_ROLE!,Input:JSON.stringify({copyId,offerId:offer.offerId}),RetryPolicy:{MaximumEventAgeInSeconds:3600,MaximumRetryAttempts:3},DeadLetterConfig:{Arn:process.env.OFFER_FAILURES_ARN!}}};
  const reminderAt=reminderScheduleAt(offer);
  const jobs=[input,...(reminderAt?[{...input,Name:offerReminderScheduleName(offer.offerId),ScheduleExpression:`at(${reminderAt})`,Target:{...input.Target,Input:JSON.stringify({copyId,offerId:offer.offerId,kind:'REMINDER'})}}]:[])];
  for(const job of jobs)try{await scheduler.send(new CreateScheduleCommand(job));}catch(error){if((error as Error).name!=='ConflictException')throw error;await scheduler.send(new UpdateScheduleCommand(job));}
}
export const handler = async (event:unknown, context:Context) => {
  const config={books:process.env.BOOKS_TABLE!,waitlist:process.env.WAITLIST_TABLE!,users:process.env.USERS_TABLE!,alerts:process.env.ALERTS_TABLE!,campusId:process.env.CAMPUS_ID!};
  const run=(copyId:string,expected?:string)=>reconcileOffers(db,config,copyId,offer=>scheduleExpiry(copyId,offer,context.invokedFunctionArn),expected);
  if(!event || typeof event!=='object' || !('Records' in event)){const input=offerExpirySchema.parse(event);if(input.kind==='REMINDER')await remindOffer(db,config,input.copyId,input.offerId);else await run(input.copyId,input.offerId);return {processed:true};}
  const failures:{itemIdentifier:string}[]=[];
  for(const record of (event as DynamoDBStreamEvent).Records){if(!['INSERT','MODIFY'].includes(record.eventName??''))continue;try{const copyId=record.dynamodb?.Keys?.copyId?.S;if(copyId)await run(copyId);}catch(error){console.error('Waitlist offer reconciliation failed',{eventId:record.eventID,errorName:(error as Error).name});failures.push({itemIdentifier:record.dynamodb!.SequenceNumber!});}}
  return {batchItemFailures:failures};
};
