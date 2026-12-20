import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand, QueryCommand, ScanCommand, UpdateCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { SchedulerClient, GetScheduleCommand, ListSchedulesCommand, DeleteScheduleCommand } from '@aws-sdk/client-scheduler';
import { cleanupLoanAlerts } from './cleanup-loan-alerts.mjs';
const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
const preferenceMode=process.argv.includes('--preferences');
const file = new URL(preferenceMode?'../artifacts/notification-preference-fixtures.json':'../artifacts/waitlist-offer-fixtures.json', import.meta.url);
const reportFile = new URL(preferenceMode?'../artifacts/notification-preferences-verification.json':'../artifacts/waitlist-offers-verification.json', import.meta.url);
const aws = args => JSON.parse(execFileSync('aws', [...args, '--region', stack.Region, '--output', 'json', '--no-cli-pager', '--cli-connect-timeout', '10', '--cli-read-timeout', '30'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim() || '{}');
const resources = aws(['cloudformation', 'list-stack-resources', '--stack-name', 'WinterShelf']).StackResourceSummaries;
const table = prefix => resources.find(row => row.ResourceType === 'AWS::DynamoDB::Table' && row.LogicalResourceId.startsWith(prefix)).PhysicalResourceId;
const tables = { loans: table('Loans'), books: table('BookCopies'), journey: table('BookJourney'), alerts: table('Alerts'), waitlist: table('Waitlist'), users: table('Users'), wishes:table('Wishes'), matches:table('Notifications') };
const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: stack.Region }), { marshallOptions: { removeUndefinedValues: true } });
const scheduler = new SchedulerClient({ region: stack.Region });
const retryNetwork = async action => { for (let attempt = 0; ; attempt++) { try { return await action(); } catch (error) { const code = error.code ?? error.cause?.code; if (attempt >= 4 || !['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) throw error; await new Promise(resolve => setTimeout(resolve, 1500)); } } };
const sendDb = db.send.bind(db); db.send = command => retryNetwork(() => sendDb(command));
const sendScheduler = scheduler.send.bind(scheduler); scheduler.send = command => retryNetwork(() => sendScheduler(command));
const previousReport = JSON.parse(await readFile(reportFile, 'utf8').catch(() => '{}'));
if (previousReport.cleanupComplete === false && !process.argv.includes('--cleanup')) throw new Error('Existing waitlist verification fixtures need --cleanup before a new run.');
let fixture = { loanIds: [], copyIds: [], testUsers: [], offerIds: [] }; const passed = []; const tokens = {};
const save = () => writeFile(file, JSON.stringify(fixture, null, 2));
const pass = text => { passed.push(text); console.log(`PASS ${text}`); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function cleanup() {
  await restorePreferences();
  for (const loanId of fixture.loanIds) await db.send(new DeleteCommand({ TableName: tables.loans, Key: { loanId } }));
  for (const copyId of fixture.copyIds) {
    const entries = await db.send(new QueryCommand({ TableName: tables.journey, KeyConditionExpression: 'copyId = :copy', ExpressionAttributeValues: { ':copy': copyId }, ConsistentRead: true }));
    for (const entry of entries.Items ?? []) await db.send(new DeleteCommand({ TableName: tables.journey, Key: { copyId, entryId: entry.entryId } }));
    const members=await db.send(new QueryCommand({TableName:tables.waitlist,KeyConditionExpression:'copyId = :copy',ExpressionAttributeValues:{':copy':copyId},ConsistentRead:true}));
    for(const member of members.Items??[])await db.send(new DeleteCommand({TableName:tables.waitlist,Key:{copyId,userId:member.userId}}));
    await db.send(new DeleteCommand({ TableName: tables.books, Key: { copyId } }));
  }
  for(const wishId of fixture.wishIds??[])await db.send(new DeleteCommand({TableName:tables.wishes,Key:{wishId}}));
  let matchCursor;do{const page=await db.send(new ScanCommand({TableName:tables.matches,ConsistentRead:true,ExclusiveStartKey:matchCursor}));for(const item of page.Items??[])if(fixture.copyIds.includes(item.copyId))await db.send(new DeleteCommand({TableName:tables.matches,Key:{notificationId:item.notificationId}}));matchCursor=page.LastEvaluatedKey;}while(matchCursor);
  await cleanupLoanAlerts(stack, fixture.loanIds);
  let cursor; do{const page=await db.send(new ScanCommand({TableName:tables.alerts,ConsistentRead:true,ExclusiveStartKey:cursor}));for(const alert of page.Items??[])if(fixture.copyIds.includes(alert.copyId))await db.send(new DeleteCommand({TableName:tables.alerts,Key:{notificationId:alert.notificationId}}));cursor=page.LastEvaluatedKey;}while(cursor);
  await cleanupOfferJobs();
  for(const user of fixture.testUsers??[]){if(user.userId)await db.send(new DeleteCommand({TableName:tables.users,Key:{userId:user.userId}}));try{aws(['cognito-idp','admin-delete-user','--user-pool-id',stack.UserPoolId,'--username',user.username]);}catch(error){if(!error.stderr?.toString().includes('UserNotFoundException'))throw new Error('Temporary waitlist identity cleanup failed.');}}
  for(const name of ['.env.waitlist-offer-test','.env.waitlist-offer-admin'])await unlink(new URL(`../${name}`,import.meta.url)).catch(error=>{if(error.code!=='ENOENT')throw error;});
  console.log('Removed isolated waitlist fixtures and schedules.');
}
Amplify.configure({ Auth: { Cognito: { userPoolId: stack.UserPoolId, userPoolClientId: stack.UserPoolClientId } } });
if (process.argv.includes('--cleanup')) { fixture = JSON.parse(await readFile(file, 'utf8')); await cleanup(); const report = JSON.parse(await readFile(reportFile, 'utf8').catch(() => '{}')); await writeFile(reportFile, JSON.stringify({ ...report, cleanupComplete: true }, null, 2)); process.exit(0); }

const date = when => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(when);
const today = date(new Date()), due = date(new Date(Date.now() + 86400000));
async function call(path, role, body, expected = 200, method = body === undefined ? 'GET' : 'POST') {
  const result = await retryNetwork(() => fetch(`${stack.ApiUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${tokens[role]}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) }));
  const data = await result.json(); assert.equal(result.status, expected, `${path}: ${result.status} ${data.message ?? ''}`); return data;
}
async function alerts(role, loanId) {
  let cursor; const all = [];
  do { const page = await call(`/me/alerts${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, role); all.push(...page.alerts); cursor = page.nextCursor; } while (cursor);
  return loanId ? all.filter(item => item.loanId === loanId) : all;
}
async function until(fn, message, limit = 240000) { const start = Date.now(); while (Date.now() - start < limit) { const result = await fn(); if (result) return result; await sleep(5000); } throw new Error(`Timed out: ${message}`); }
async function reservation(label, role='peer') {
  const copyId=randomUUID(),loanId=randomUUID();fixture.copyIds.push(copyId);fixture.loanIds.push(loanId);await save();
  await call('/books','owner',{copyId,title:`Waitlist verification · ${label}`,author:'Winter Shelf verification',category:'Other',condition:'Temporary test fixture. No physical offer.',pickupLocation:'Demo campus library',availableFrom:today,availableUntil:date(new Date(Date.now()+7*86400000))},201);
  await call('/loans',role,{loanId,copyId,pickupDate:today,dueDate:due},201);await call(`/loans/${loanId}/approve`,'owner',{});
  const {code}=await call(`/loans/${loanId}/pickup-code`,role,{});return (await call(`/loans/${loanId}/pickup`,'owner',{code})).loan;
}
const schedule = async (loan, kind) => { try { return await scheduler.send(new GetScheduleCommand({ Name: `ws-${loan.loanId}-${kind}`, GroupName: stack.ReminderScheduleGroup })); } catch (e) { if (e.name === 'ResourceNotFoundException') return null; throw e; } };
async function invokeCopy(copyId) {
  const payload=new URL('../artifacts/waitlist-test-input.json',import.meta.url),output=new URL('../artifacts/waitlist-test-output.json',import.meta.url);const {fileURLToPath}=await import('node:url');
  await writeFile(payload,JSON.stringify({Records:[{eventName:'MODIFY',eventID:'controlled-retry',dynamodb:{Keys:{copyId:{S:copyId}},SequenceNumber:'1'}}]}));
  const response=aws(['lambda','invoke','--function-name',stack.WaitlistWorkerArn,'--payload',`fileb://${fileURLToPath(payload)}`,fileURLToPath(output)]);assert.ok(!response.FunctionError);assert.deepEqual(JSON.parse(await readFile(output,'utf8')).batchItemFailures,[]);
}
const state=async(copy,role='borrower')=>{const result=await call(`/books/${copy}/waitlist`,role);if(result.offer&&!fixture.offerIds.includes(result.offer.offerId)){fixture.offerIds.push(result.offer.offerId);await save();}return result;};
const join=(copy,role='borrower',joinId=randomUUID(),expected=201)=>call(`/books/${copy}/waitlist`,role,{joinId},expected);
const leave=(entry,role='borrower',expected=200)=>call(`/books/${entry.copyId}/waitlist/leave`,role,{joinId:entry.joinId},expected);
async function ownAlerts(role,copyId){return (await alerts(role)).filter(row=>row.copyId===copyId&&row.kind==='WAITLIST_OFFER');}
async function borrowAgain(copyId){const loanId=randomUUID();fixture.loanIds.push(loanId);await save();await call('/loans','borrower',{loanId,copyId,pickupDate:today,dueDate:due},201);await call(`/loans/${loanId}/approve`,'owner',{});const {code}=await call(`/loans/${loanId}/pickup-code`,'borrower',{});return (await call(`/loans/${loanId}/pickup`,'owner',{code})).loan;}

async function cleanupOfferJobs(){
  if(!stack.WaitlistOfferScheduleGroup)return;
  for(const offerId of fixture.offerIds??[])try{await scheduler.send(new DeleteScheduleCommand({Name:`ws-offer-${offerId}`,GroupName:stack.WaitlistOfferScheduleGroup}));}catch(error){if(error.name!=='ResourceNotFoundException')throw error;}
  let empty=0;for(let attempt=0;attempt<8&&empty<2;attempt++){
    let cursor;const jobs=[];do{const page=await scheduler.send(new ListSchedulesCommand({GroupName:stack.WaitlistOfferScheduleGroup,NamePrefix:'ws-offer-',NextToken:cursor}));jobs.push(...page.Schedules??[]);cursor=page.NextToken;}while(cursor);
    let found=0;for(const job of jobs)try{const detail=await scheduler.send(new GetScheduleCommand({Name:job.Name,GroupName:stack.WaitlistOfferScheduleGroup}));const input=JSON.parse(detail.Target.Input);if(fixture.copyIds.includes(input.copyId)){found++;await scheduler.send(new DeleteScheduleCommand({Name:job.Name,GroupName:stack.WaitlistOfferScheduleGroup}));}}catch(error){if(error.name!=='ResourceNotFoundException')throw error;}
    empty=found?0:empty+1;if(empty<2)await sleep(2000);
  }assert.equal(empty,2,'Temporary offer jobs must be removed.');
}
const claimBody=(copyId,offerId)=>({copyId,offerId,loanId:randomUUID(),pickupDate:today,dueDate:due});
async function claim(copyId,offerId,role='borrower',body=claimBody(copyId,offerId),expected=201){if(!fixture.loanIds.includes(body.loanId)){fixture.loanIds.push(body.loanId);await save();}return (await call('/loans',role,body,expected)).loan;}
const offered=async(copyId,role='borrower')=>until(async()=>{const result=await state(copyId,role);return result.offer?.state==='OFFERED'&&result.offer;},`timed offer for ${role}`);
const expiryJob=async offerId=>{try{return await scheduler.send(new GetScheduleCommand({Name:`ws-offer-${offerId}`,GroupName:stack.WaitlistOfferScheduleGroup}));}catch(error){if(error.name==='ResourceNotFoundException')return null;throw error;}};
async function invokeExpiry(copyId,offerId,kind){const input=new URL('../artifacts/offer-expiry-input.json',import.meta.url),output=new URL('../artifacts/offer-expiry-output.json',import.meta.url);const {fileURLToPath}=await import('node:url');await writeFile(input,JSON.stringify({copyId,offerId,...(kind?{kind}:{})}));const response=aws(['lambda','invoke','--function-name',stack.WaitlistWorkerArn,'--payload',`fileb://${fileURLToPath(input)}`,fileURLToPath(output)]);assert.ok(!response.FunctionError);assert.deepEqual(JSON.parse(await readFile(output,'utf8')),{processed:true});}
const assert24h=offer=>assert.equal(Date.parse(offer.expiresAt)-Date.parse(offer.offeredAt),86400000);
async function release(loan){await call(`/loans/${loan.loanId}/return`,'owner',{});}
async function complete(loan,role='borrower'){await call(`/loans/${loan.loanId}/approve`,'owner',{});const {code}=await call(`/loans/${loan.loanId}/pickup-code`,role,{});await call(`/loans/${loan.loanId}/pickup`,'owner',{code});await release(loan);}
async function restorePreferences(){
  if(!fixture.originalPreferences||!Object.keys(fixture.originalPreferences).length)return;
  const demo=JSON.parse(await readFile(new URL('../.env.demo',import.meta.url),'utf8'));
  for(const [role,preferences] of Object.entries(fixture.originalPreferences)){
    if(!tokens[role]){const account=demo.accounts.find(row=>row.role===role);await signOut();assert.ok((await signIn({username:account.email,password:account.password})).isSignedIn);tokens[role]=(await fetchAuthSession()).tokens.accessToken.toString();}
    const current=await call('/me/notification-preferences',role);
    await call('/me/notification-preferences',role,{preferences,expectedVersion:current.version},200,'PUT');
    delete fixture.originalPreferences[role];await save();
  }
}
async function invokeLoanReminder(loan){
  const {fileURLToPath}=await import('node:url');const input=new URL('../artifacts/preference-reminder-input.json',import.meta.url),output=new URL('../artifacts/preference-reminder-output.json',import.meta.url);
  await writeFile(input,JSON.stringify({loanId:loan.loanId,kind:'DUE_SOON',expectedDueDate:loan.dueDate,expectedPlanVersion:0}));
  const result=aws(['lambda','invoke','--function-name',stack.ReminderWorkerArn,'--payload',`fileb://${fileURLToPath(input)}`,fileURLToPath(output)]);assert.ok(!result.FunctionError);return JSON.parse(await readFile(output,'utf8'));
}
async function verifyPreferences(){
  const originals={};for(const role of ['owner','borrower'])originals[role]=(await call('/me/notification-preferences',role)).preferences;
  fixture.originalPreferences=originals;await save();
  const prefs=async(role,changes)=>{const previous=await call('/me/notification-preferences',role);return call('/me/notification-preferences',role,{preferences:{...previous.preferences,...changes},expectedVersion:previous.version},200,'PUT');};
  const initial=await call('/me/notification-preferences','borrower');assert.equal(Object.keys(initial.preferences).length,9);
  const muted=await prefs('borrower',Object.fromEntries(Object.keys(initial.preferences).map(key=>[key,false])));
  assert.deepEqual((await call('/me/notification-preferences','borrower')).preferences,muted.preferences);
  await call('/me/notification-preferences','borrower',{preferences:initial.preferences,expectedVersion:initial.version},409,'PUT');
  await call('/me/notification-preferences','borrower',{preferences:initial.preferences,expectedVersion:muted.version,userId:'another-reader'},400,'PUT');
  await call('/me/notification-preferences','borrower',{preferences:{...initial.preferences,returnReminders:'false'},expectedVersion:muted.version},400,'PUT');
  await call('/me/notification-preferences',undefined,undefined,401);
  assert.deepEqual((await call('/me/notification-preferences','owner')).preferences,originals.owner);
  pass('All nine preferences persist privately; authentication, strict validation and stale-save protection hold');
  await prefs('owner',{requestUpdates:false});
  const silent=await reservation('muted lifecycle','borrower');
  assert.equal((await alerts('borrower',silent.loanId)).length,0);assert.equal((await alerts('owner',silent.loanId)).length,0);
  assert.equal((await invokeLoanReminder(silent)).delivered,false);assert.equal((await alerts('borrower',silent.loanId)).length,0);
  await release(silent);assert.equal((await alerts('borrower',silent.loanId)).length,0);
  pass('Muted request, pickup, return and due-date reminders create no alerts while borrowing still completes');
  await until(async()=>!(await call(`/books/${silent.copyId}`,'borrower')).book.waitlistHeld,'returned preference copy released');
  const wish=(await call('/wishes','borrower',{title:silent.titleSnapshot,author:'Winter Shelf verification',note:'Temporary notification-preference verification.'},201)).wish;
  fixture.wishIds=[...(fixture.wishIds??[]),wish.wishId];await save();await call('/me/wishes','borrower');
  assert.equal((await call('/me/notifications','borrower')).notifications.filter(row=>row.copyId===silent.copyId).length,0);
  await prefs('borrower',{bookMatches:true});await call('/me/wishes','borrower');
  await until(async()=>(await call('/me/notifications','borrower')).notifications.some(row=>row.copyId===silent.copyId),'re-enabled wishlist match');
  await prefs('borrower',{bookMatches:false});assert.ok((await call('/me/notifications','borrower')).notifications.some(row=>row.copyId===silent.copyId));
  pass('Wishlist matches respect their own preference and earlier matches remain after muting');

  const queued=await reservation('preference-controlled offer');await join(queued.copyId);await release(queued);const offer=await offered(queued.copyId);
  assert24h(offer);assert.equal((await ownAlerts('borrower',queued.copyId)).length,0);
  await db.send(new UpdateCommand({TableName:tables.books,Key:{copyId:queued.copyId},UpdateExpression:'SET waitlistOffer.expiresAt = :expires',ConditionExpression:'waitlistOffer.offerId = :offer',ExpressionAttributeValues:{':expires':new Date(Date.now()+45*60000).toISOString(),':offer':offer.offerId}}));
  const reminderName=`ws-offer-reminder-${offer.offerId}`;
  await until(async()=>{try{const job=await scheduler.send(new GetScheduleCommand({Name:reminderName,GroupName:stack.WaitlistOfferScheduleGroup}));return Date.parse(job.ScheduleExpression.slice(3,-1)+'Z')<Date.now()+5*60000;}catch(error){if(error.name==='ResourceNotFoundException')return false;throw error;}},'muted offer reminder catch-up schedule');
  console.log('Waiting for the existing real reminder schedule to complete while offer-expiry reminders are disabled.');
  await until(async()=>{try{await scheduler.send(new GetScheduleCommand({Name:reminderName,GroupName:stack.WaitlistOfferScheduleGroup}));return false;}catch(error){if(error.name==='ResourceNotFoundException')return true;throw error;}},'scheduled muted callback',300000);
  await sleep(5000);assert.equal((await alerts('borrower')).filter(row=>row.copyId===queued.copyId).length,0);
  await invokeExpiry(queued.copyId,offer.offerId,'REMINDER');assert.equal((await alerts('borrower')).filter(row=>row.copyId===queued.copyId).length,0);
  pass('Muted waitlist offers retain their exclusive hold and a real scheduled expiry reminder respects the latest settings');
  await prefs('borrower',{offerExpiryReminders:true});await invokeExpiry(queued.copyId,offer.offerId,'REMINDER');
  const restored=await until(async()=>(await alerts('borrower')).find(row=>row.copyId===queued.copyId&&row.kind==='WAITLIST_OFFER_EXPIRING'),'re-enabled expiry reminder');assert.equal(restored.current,true);
  assert.equal((await ownAlerts('borrower',queued.copyId)).length,0);
  await call(`/alerts/${restored.notificationId}/read`,'borrower',{});const readAt=(await alerts('borrower')).find(row=>row.notificationId===restored.notificationId).readAt;
  await prefs('borrower',{offerExpiryReminders:false});assert.equal((await alerts('borrower')).find(row=>row.notificationId===restored.notificationId).readAt,readAt);
  pass('Offer reminders can be re-enabled independently of offer alerts; muting preserves earlier notifications and read state');
  await prefs('owner',{requestUpdates:true});const claimed=await claim(queued.copyId,offer.offerId);await complete(claimed);
  await until(async()=>(await alerts('owner',claimed.loanId)).some(row=>row.kind==='REQUEST_RECEIVED'),'re-enabled owner request alert');
  assert.equal((await alerts('borrower',claimed.loanId)).length,0);
  pass('One reader’s settings do not mute the owner; re-enabled request alerts arrive and the claim completes through return');
  await prefs('borrower',{returnReminders:true});const reminded=await reservation('re-enabled due reminder','borrower');assert.equal((await invokeLoanReminder(reminded)).delivered,true);
  await until(async()=>(await alerts('borrower',reminded.loanId)).some(row=>row.kind==='DUE_SOON'),'re-enabled due reminder');await release(reminded);
  const beforeProfile=(await call('/me','borrower')).profile; const beforeName=beforeProfile.displayName;
  await call('/me','borrower',{location:beforeProfile.location,displayName:beforeName},200,'PUT');assert.equal((await call('/me/notification-preferences','borrower')).preferences.returnReminders,true);
  pass('Re-enabled due reminders are delivered and profile updates preserve notification settings');
  await restorePreferences();
}
let success=false;
await save();await writeFile(reportFile,JSON.stringify({startedAt:new Date().toISOString(),success:false,cleanupComplete:false,passed:[]},null,2));
try{
  const demo=JSON.parse(await readFile(new URL('../.env.demo',import.meta.url),'utf8'));assert.equal(demo.pool,stack.UserPoolId);
  for(const account of demo.accounts){await signOut();assert.ok((await signIn({username:account.email,password:account.password})).isSignedIn);tokens[account.role]=(await fetchAuthSession()).tokens.accessToken.toString();}
  const accounts=[];const {fileURLToPath}=await import('node:url');
  for(const role of ['peer','second']){
    const email=`winter-waitlist-${randomUUID()}@example.invalid`;const password=`Ws9!${randomBytes(24).toString('base64url')}`;const user={username:email};fixture.testUsers.push(user);await save();
    aws(['cognito-idp','admin-create-user','--user-pool-id',stack.UserPoolId,'--username',email,'--message-action','SUPPRESS','--user-attributes',JSON.stringify([{Name:'email',Value:email},{Name:'email_verified',Value:'true'}])]);
    const adminFile=new URL('../.env.waitlist-offer-admin',import.meta.url);await writeFile(adminFile,JSON.stringify({UserPoolId:stack.UserPoolId,Username:email,Password:password,Permanent:true}));aws(['cognito-idp','admin-set-user-password','--cli-input-json',`file://${fileURLToPath(adminFile)}`]);
    await signOut();assert.ok((await signIn({username:email,password})).isSignedIn);const session=await fetchAuthSession();tokens[role]=session.tokens.accessToken.toString();user.userId=String(session.tokens.accessToken.payload.sub);await save();
    const profile=await fetch(`${stack.ApiUrl}/me`,{method:'PUT',headers:{Authorization:`Bearer ${tokens[role]}`,'Content-Type':'application/json'},body:JSON.stringify({location:{state:'Maharashtra',city:'Mumbai',area:'Andheri'},displayName:`Waitlist verification ${role}`}),signal:AbortSignal.timeout(30000)});assert.equal(profile.status,200);
    accounts.push({role,email,password,userId:user.userId});await writeFile(new URL('../.env.waitlist-offer-test',import.meta.url),JSON.stringify({pool:stack.UserPoolId,accounts}));
  }

  if(preferenceMode)await verifyPreferences();
  else {
  const loan=await reservation('24-hour expiry');const copy=loan.copyId;
  await join(copy);await join(copy,'second');await release(loan);
  const first=await offered(copy);assert24h(first);assert.equal((await state(copy,'second')).offer,undefined);
  const publicBook=(await call(`/books/${copy}`,'second')).book;assert.equal(publicBook.waitlistHeld,true);for(const field of ['waitlistOffer','waitlistPending','waitlistRevision'])assert.equal(publicBook[field],undefined);
  await until(async()=>(await ownAlerts('borrower',copy)).some(row=>row.current&&row.offerId===first.offerId),'head-only offer notification');assert.equal((await ownAlerts('second',copy)).length,0);
  await claim(copy,undefined,'second',claimBody(copy,undefined),409);await claim(copy,undefined,'borrower',claimBody(copy,undefined),409);
  pass('Return gives only the first reader a private 24-hour offer; ordinary requests cannot bypass it and public books hide recipients');
  const job=await until(()=>expiryJob(first.offerId),'24-hour expiry schedule');assert.equal(job.ActionAfterCompletion,'DELETE');assert.equal(JSON.parse(job.Target.Input).offerId,first.offerId);
  const notice=(await ownAlerts('borrower',copy)).find(row=>row.offerId===first.offerId);await call(`/alerts/${notice.notificationId}/read`,'borrower',{});const readAt=(await ownAlerts('borrower',copy)).find(row=>row.notificationId===notice.notificationId).readAt;
  await invokeCopy(copy);assert.equal((await state(copy)).offer.expiresAt,first.expiresAt);assert.equal((await ownAlerts('borrower',copy)).length,1);assert.equal((await ownAlerts('borrower',copy))[0].readAt,readAt);
  pass('Offer scheduling and retries preserve the original deadline, one alert and its read timestamp');
  await invokeExpiry(copy,first.offerId,'REMINDER');assert.equal((await alerts('borrower')).filter(row=>row.copyId===copy&&row.kind==='WAITLIST_OFFER_EXPIRING').length,0);
  pass('A premature callback cannot send an offer-expiry reminder outside its final hour');
  // Only this registered fixture is shortened; production offer creation still uses 24 hours.
  assert.ok(fixture.copyIds.includes(copy));const shortExpiry=new Date(Date.now()+240000).toISOString();
  await db.send(new UpdateCommand({TableName:tables.books,Key:{copyId:copy},UpdateExpression:'SET waitlistOffer.expiresAt = :expires',ConditionExpression:'waitlistOffer.offerId = :offer',ExpressionAttributeValues:{':expires':shortExpiry,':offer':first.offerId}}));
  const expectedAt=`at(${new Date(Math.ceil(Date.parse(shortExpiry)/60000)*60000).toISOString().slice(0,19)})`;
  await until(async()=>{const job=await expiryJob(first.offerId);return job?.ScheduleExpression===expectedAt;},'shortened fixture schedule reconciliation');
  const reminderJob=await until(async()=>{try{return await scheduler.send(new GetScheduleCommand({Name:`ws-offer-reminder-${first.offerId}`,GroupName:stack.WaitlistOfferScheduleGroup}));}catch(error){if(error.name==='ResourceNotFoundException')return null;throw error;}},'offer reminder schedule');
  assert.equal(JSON.parse(reminderJob.Target.Input).kind,'REMINDER');assert.equal(reminderJob.ActionAfterCompletion,'DELETE');
  console.log('Waiting for the real scheduled offer-expiry reminder on the shortened fixture.');
  const reminder=await until(async()=>(await alerts('borrower')).find(row=>row.copyId===copy&&row.kind==='WAITLIST_OFFER_EXPIRING'&&row.current),'scheduled reminder delivered',240000);
  assert.ok(Date.now()<Date.parse(shortExpiry));assert.equal(reminder.offerExpiresAt,shortExpiry);
  assert.equal((await alerts('second')).filter(row=>row.copyId===copy&&row.kind==='WAITLIST_OFFER_EXPIRING').length,0);
  await call(`/alerts/${reminder.notificationId}/read`,'borrower',{});const reminderRead=(await alerts('borrower')).find(row=>row.notificationId===reminder.notificationId).readAt;
  await invokeExpiry(copy,first.offerId,'REMINDER');
  const repeated=(await alerts('borrower')).filter(row=>row.notificationId===reminder.notificationId);assert.equal(repeated.length,1);assert.equal(repeated[0].readAt,reminderRead);
  pass('Real Scheduler delivers one private reminder before expiry; duplicate delivery preserves its read timestamp');
  console.log('Waiting for real EventBridge expiry of the shortened test fixture; no expiry handler has been manually invoked.');
  const next=await offered(copy,'second');assert24h(next);assert.equal((await state(copy)).entry,null);assert.notEqual(next.offerId,first.offerId);
  await until(async()=>(await ownAlerts('second',copy)).some(row=>row.current&&row.offerId===next.offerId),'next-reader notification');
  await invokeExpiry(copy,first.offerId);assert.equal((await state(copy,'second')).offer.offerId,next.offerId);
  await claim(copy,first.offerId,'borrower',claimBody(copy,first.offerId),409);
  await invokeExpiry(copy,first.offerId,'REMINDER');assert.equal((await alerts('borrower')).find(row=>row.notificationId===reminder.notificationId).current,false);
  assert.equal((await alerts('second')).filter(row=>row.copyId===copy&&row.kind==='WAITLIST_OFFER_EXPIRING').length,0);
  pass('Expired and replaced offer reminders become historical without notifying the next reader early');
  pass('Real Scheduler expiry removes the missed head and gives the next reader a fresh 24 hours; stale expiry events and expired claims are harmless');
  await db.send(new UpdateCommand({TableName:tables.books,Key:{copyId:copy},UpdateExpression:'SET waitlistOffer.expiresAt = :expires',ConditionExpression:'waitlistOffer.offerId = :offer',ExpressionAttributeValues:{':expires':new Date(Date.now()+45*60000).toISOString(),':offer':next.offerId}}));
  const bodies=[claimBody(copy,next.offerId),claimBody(copy,next.offerId)];fixture.loanIds.push(...bodies.map(body=>body.loanId));await save();
  const claims=await Promise.all(bodies.map(async body=>{const response=await fetch(`${stack.ApiUrl}/loans`,{method:'POST',headers:{Authorization:`Bearer ${tokens.second}`,'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:response.status,data:await response.json()};}));
  assert.deepEqual(claims.map(row=>row.status).sort(),[201,409]);const claimed=claims.find(row=>row.status===201).data.loan;
  assert.equal((await state(copy,'second')).offer.state,'CLAIMED');await leave((await state(copy,'second')).entry,'second',409);
  await invokeExpiry(copy,next.offerId,'REMINDER');assert.equal((await alerts('second')).filter(row=>row.copyId===copy&&row.kind==='WAITLIST_OFFER_EXPIRING').length,0);
  await invokeExpiry(copy,next.offerId);assert.equal((await state(copy,'second')).offer.state,'CLAIMED');
  await join(copy,'borrower');await call(`/loans/${claimed.loanId}/decline`,'owner',{});const renewed=await offered(copy);assert24h(renewed);
  pass('Only one competing claim succeeds; claimed offers survive expiry events and owner decline advances the queue');
  const body=claimBody(copy,renewed.offerId);const requested=await claim(copy,renewed.offerId,'borrower',body);assert.equal((await call('/loans','borrower',body)).loan.loanId,requested.loanId);
  await complete(requested);assert.equal((await state(copy)).entry,null);
  await until(async()=>{const book=(await call(`/books/${copy}`,'borrower')).book;return book.status==='AVAILABLE'&&!book.waitlistHeld;},'empty queue opens copy');
  const ordinary=await claim(copy,undefined,'second',claimBody(copy,undefined));await call(`/loans/${ordinary.loanId}/cancel`,'second',{});
  pass('A successful claim follows owner approval, pickup and return; an empty queue restores ordinary borrowing');
  const passing=await reservation('pass offer');await join(passing.copyId);await join(passing.copyId,'second');await release(passing);
  const passedOffer=await offered(passing.copyId);const oldEntry=(await state(passing.copyId)).entry;await leave(oldEntry);const afterPass=await offered(passing.copyId,'second');assert24h(afterPass);await leave(oldEntry);
  await invokeExpiry(passing.copyId,passedOffer.offerId);assert.equal((await state(passing.copyId,'second')).offer.offerId,afterPass.offerId);
  const pendingClaim=await claim(passing.copyId,afterPass.offerId,'second');await join(passing.copyId,'borrower');await call(`/loans/${pendingClaim.loanId}/cancel`,'second',{});assert.equal((await offered(passing.copyId)).state,'OFFERED');
  pass('Leaving an offer and cancelling a pending claim each advance to the next waiting reader without stale timers stealing a newer offer');
  const race=await reservation('claim-leave race');await join(race.copyId);await join(race.copyId,'second');await release(race);const racingOffer=await offered(race.copyId);const racingEntry=(await state(race.copyId)).entry;const racingBody=claimBody(race.copyId,racingOffer.offerId);fixture.loanIds.push(racingBody.loanId);await save();
  const raw=async(path,body)=>{const response=await fetch(`${stack.ApiUrl}${path}`,{method:'POST',headers:{Authorization:`Bearer ${tokens.borrower}`,'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:response.status,data:await response.json()};};
  const [claimResult,leaveResult]=await Promise.all([raw('/loans',racingBody),raw(`/books/${race.copyId}/waitlist/leave`,{joinId:racingEntry.joinId})]);
  assert.ok((claimResult.status===201&&leaveResult.status===409)||(claimResult.status===409&&leaveResult.status===200));if(claimResult.status===201)await call(`/loans/${racingBody.loanId}/cancel`,'borrower',{});assert.ok((await offered(race.copyId,'second')).offerId);
  pass('Claim racing leave has one winner and preserves the next reader’s exclusive offer');
  // An ordinary pending request created before a reservation cannot be approved through a later offer.
  const guarded=await reservation('owner approval guard');await join(guarded.copyId);await release(guarded);const guardedOffer=await offered(guarded.copyId);
  const bogus=claimBody(guarded.copyId,undefined);fixture.loanIds.push(bogus.loanId);await save();
  await db.send(new PutCommand({TableName:tables.loans,Item:{...bogus,ownerId:guarded.ownerId,borrowerId:fixture.testUsers[1].userId,ownerName:guarded.ownerName,borrowerName:'Earlier pending test reader',campusId:guarded.campusId,titleSnapshot:guarded.titleSnapshot,pickupLocation:guarded.pickupLocation,status:'REQUESTED',createdAt:new Date().toISOString()}}));
  await call(`/loans/${bogus.loanId}/approve`,'owner',{},409);assert.equal((await state(guarded.copyId)).offer.offerId,guardedOffer.offerId);
  pass('Owner approval of an ordinary earlier request cannot bypass an active timed offer');
  }
  if(process.argv.includes('--keep')){const browser=await reservation('browser timed offer');await join(browser.copyId);await join(browser.copyId,'second');await release(browser);fixture.browserCopyId=browser.copyId;fixture.browserSourceLoanId=browser.loanId;const browserOffer=await offered(browser.copyId);await db.send(new UpdateCommand({TableName:tables.books,Key:{copyId:browser.copyId},UpdateExpression:'SET waitlistOffer.expiresAt = :expires',ConditionExpression:'waitlistOffer.offerId = :offer',ExpressionAttributeValues:{':expires':new Date(Date.now()+45*60000).toISOString(),':offer':browserOffer.offerId}}));await invokeExpiry(browser.copyId,browserOffer.offerId,'REMINDER');await save();}
  success=true;
}finally{
  if(preferenceMode)await restorePreferences();
  await signOut();const keep=success&&process.argv.includes('--keep');let cleanupError;if(!keep)try{await cleanup();}catch(error){cleanupError=error.code??error.name;console.error('Fixture cleanup needs retry:',cleanupError);}
  await writeFile(reportFile,JSON.stringify({checkedAt:new Date().toISOString(),passed,success,cleanupComplete:!keep&&!cleanupError,cleanupError,expiryTest:preferenceMode?'Verified a normal 24-hour offer, shortened only a registered fixture into its reminder window, and observed real Scheduler completion while the recipient had reminders disabled. Re-enabling and retrying that current reminder delivered it; no public clock override was added.':'Verified normal offer duration is 24 hours, then shortened only a registered fixture to observe real EventBridge reminder delivery and expiry without changing the server clock or exposing a public test override.'},null,2));if(keep)console.log('Kept scoped timed-offer fixtures for browser testing; run --cleanup afterwards.');
}
