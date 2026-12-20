import { GetCommand, UpdateCommand, TransactWriteCommand, PutCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import { alertPreference, normalizePreferences, preferenceCategories, type NotificationPreferences } from '../../shared/notification-preferences.js';
import type { AlertKind } from '../../shared/notification-rules.js';
import { LoanError } from './pickup.js';
export const preferencesSchema = z.object({ preferences:z.object(Object.fromEntries(preferenceCategories.map(row=>[row.key,z.boolean()])) as Record<keyof NotificationPreferences,z.ZodBoolean>).strict(), expectedVersion:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER-1) }).strict();
export async function handlePreferences(route:string, body:unknown, userId:string, db:DynamoDBDocumentClient, config:{users:string;campusId:string}) {
  if(route==='GET /me/notification-preferences') {
    const profile=(await db.send(new GetCommand({TableName:config.users,Key:{userId},ConsistentRead:true}))).Item;
    if(!profile||profile.campusId!==config.campusId)throw new LoanError(409,'Complete your campus profile first.');
    return {preferences:normalizePreferences(profile.notificationPreferences),version:profile.notificationPreferencesVersion??0};
  }
  const input=preferencesSchema.parse(body);
  try { await db.send(new UpdateCommand({TableName:config.users,Key:{userId},UpdateExpression:'SET notificationPreferences = :prefs, notificationPreferencesVersion = :next, notificationPreferencesUpdatedAt = :now',ConditionExpression:`attribute_exists(userId) AND campusId = :campus AND ${input.expectedVersion===0?'(attribute_not_exists(notificationPreferencesVersion) OR notificationPreferencesVersion = :version)':'notificationPreferencesVersion = :version'}`,ExpressionAttributeValues:{':prefs':input.preferences,':version':input.expectedVersion,':next':input.expectedVersion+1,':now':new Date().toISOString(),':campus':config.campusId}})); }
  catch(error){if((error as Error).name==='ConditionalCheckFailedException')throw new LoanError(409,'Settings changed or your profile is unavailable. Reload settings before saving.');throw error;}
  return {preferences:input.preferences,version:input.expectedVersion+1};
}

// All notification producers use this adapter. Filter only notification inserts;
// keep every loan/book/membership write and every transaction condition intact.
// Read preferences afresh per send, so warm Lambda invocations cannot cache an opt-out.
export function notificationAwareClient(client:DynamoDBDocumentClient, config:{users:string;campusId:string;alerts?:string;matches?:string}):DynamoDBDocumentClient {
  return new Proxy(client,{get(target,key,receiver){
    if(key!=='send')return Reflect.get(target,key,receiver);
    return async(command:any, options?:any)=>{
      if(!(command instanceof TransactWriteCommand)&&!(command instanceof PutCommand))return target.send(command,options);
      const items=command instanceof TransactWriteCommand?command.input.TransactItems??[]:[{Put:command.input}];
      const recipients=new Map<string,NotificationPreferences|undefined>();
      const kept=[];
      for(const item of items){
        const put=item.Put, row=put?.Item;
        const category=put?.TableName===config.alerts&&config.alerts ? alertPreference[row?.kind as AlertKind] : put?.TableName===config.matches&&config.matches ? 'bookMatches' : undefined;
        if(category&&row){
          if(!recipients.has(row.userId)){
            const profile=(await target.send(new GetCommand({TableName:config.users,Key:{userId:row.userId},ConsistentRead:true}))).Item;
            recipients.set(row.userId,profile?.campusId===config.campusId ? normalizePreferences(profile.notificationPreferences):undefined);
          }
          if(row.campusId!==config.campusId||!recipients.get(row.userId)?.[category])continue;
        }
        kept.push(item);
      }
      if(!kept.length)return {preferencesSuppressed:true};
      if(command instanceof PutCommand)return target.send(command,options);
      const result=await target.send(new TransactWriteCommand({...command.input,TransactItems:kept}),options);
      return {...result,preferencesSuppressed:kept.length<items.length&&kept.every(item=>!!item.ConditionCheck)};
    };
  }});
}
