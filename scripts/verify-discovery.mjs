import { cleanupLoanAlerts } from './cleanup-loan-alerts.mjs';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';
const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
const demo = JSON.parse(await readFile(new URL('../.env.demo', import.meta.url), 'utf8'));
assert.equal(demo.pool, stack.UserPoolId);
const aws = args => { try { return JSON.parse(execFileSync('aws', [...args,'--region',stack.Region,'--output','json','--no-cli-pager'], {encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_CLI_OUTPUT_ENCODING:'UTF-8'}}).trim() || '{}'); } catch { throw new Error(`Discovery test AWS operation failed: ${args[0]} ${args[1]}`); } };
const resources = aws(['cloudformation','list-stack-resources','--stack-name','WinterShelf']).StackResourceSummaries;
const table = prefix => resources.find(item => item.ResourceType === 'AWS::DynamoDB::Table' && item.LogicalResourceId.startsWith(prefix)).PhysicalResourceId;
const tables = { books:table('BookCopies'),wishes:table('Wishes'),notifications:table('Notifications'),loans:table('Loans') };
for (const name of [tables.books,tables.wishes]) {
  const indexes=aws(['dynamodb','describe-table','--table-name',name]).Table.GlobalSecondaryIndexes??[];
  assert.ok(indexes.some(index=>index.IndexName==='titleKey-createdAt'&&index.IndexStatus==='ACTIVE'),'The title index is still building. Retry when it is ACTIVE.');
}
const copies = [], wishIds = new Set(), loanIds = [], passed = [], cleanupErrors = [];
const runId = randomUUID();
const title = `Discovery verification ${runId}`;
const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const until = new Date(Date.now()+14*86400000).toISOString().slice(0,10);
Amplify.configure({Auth:{Cognito:{userPoolId:stack.UserPoolId,userPoolClientId:stack.UserPoolClientId}}});
const tokens = {};
async function call(path, role, body, expected = 200, method = body === undefined ? 'GET' : 'POST') {
  const response = await fetch(`${stack.ApiUrl}${path}`, {method,headers:{'Content-Type':'application/json',Origin:stack.WebsiteUrl,...(role ? {Authorization:`Bearer ${tokens[role]}`} : {})},body:body === undefined ? undefined : JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  const data = await response.json(); assert.equal(response.status,expected,`${method} ${path}: ${response.status} ${data.message ?? ''}`); return data;
}
const pass = name => { passed.push(name); console.log(`PASS ${name}`); };
async function inbox(role) { return (await call('/me/notifications',role)).notifications; }
async function waitFor(check) { for(let attempt=0;attempt<30;attempt++) { const result=await check(); if(result) return result; await new Promise(resolve=>setTimeout(resolve,1000)); } throw new Error('Timed out waiting for discovery index/stream.'); }
async function copy(name=title, author='Verification author') {
  const copyId=randomUUID(); copies.push(copyId);
  return (await call('/books','owner',{copyId,title:name,author,category:'Other',condition:'Temporary discovery verification; no physical offer.',pickupLocation:'Demo library entrance',availableFrom:today,availableUntil:until},201)).book;
}
async function wish(role,name=title,author='Verification author') {
  const accountSub=JSON.parse(Buffer.from(tokens[role].split('.')[1],'base64url').toString()).sub;
  const normalize=value=>value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' ');
  const wishId=createHash('sha256').update(`campus-001:${accountSub}:${normalize(name)}:${normalize(author)}`).digest('hex'); wishIds.add(wishId);
  const result=(await call('/wishes',role,{title:name,author,note:'Temporary verification fixture'},201)).wish; wishIds.add(result.wishId); return result;
}
try {
  await call('/wishes',undefined,undefined,401); pass('Wish board requires authentication');
  for (const account of demo.accounts) { await signOut(); const result=await signIn({username:account.email,password:account.password}); assert.ok(result.isSignedIn); tokens[account.role]=(await fetchAuthSession()).tokens.accessToken.toString(); }
  const existing=await copy(`${title} existing`);
  await new Promise(resolve=>setTimeout(resolve,1000));
  const existingWish=await wish('borrower',`${title} existing`);
  const first=await waitFor(async()=> (await inbox('borrower')).find(item=>item.wishId===existingWish.wishId && item.copyId===existing.copyId));
  assert.ok(first.available && first.wishOpen); pass('A new wish matches an existing available copy');
  const replay=(await call('/wishes','borrower',{title:`  ${title.toUpperCase()} EXISTING!!`,author:'Verification author'},200)).wish;
  assert.equal(replay.wishId,existingWish.wishId); pass('Normalized duplicate wishes are idempotent');
  await call(`/wishes/${existingWish.wishId}/close`,'owner',{},404);
  await call(`/notifications/${first.notificationId}/read`,'owner',{},404); pass('Wish and inbox actions enforce authenticated ownership');
  const watching=await wish('borrower'); const selfWish=await wish('owner');
  const otherAuthor=await copy(title,'Different writer');
  const fresh=await copy();
  // Poll the notification endpoint only: this must exercise the stream, not read repair.
  const streamed=await waitFor(async()=> (await inbox('borrower')).find(item=>item.wishId===watching.wishId && item.copyId===fresh.copyId));
  assert.ok(!(await inbox('borrower')).some(item=>item.wishId===watching.wishId && item.copyId===otherAuthor.copyId));
  assert.ok(!(await inbox('owner')).some(item=>item.wishId===selfWish.wishId)); pass('New listings trigger stream matches; author mismatch and self-owned copies are excluded');
  await call(`/notifications/${streamed.notificationId}/read`,'borrower',{});
  await call('/me/wishes','borrower');
  const repaired=(await inbox('borrower')).filter(item=>item.notificationId===streamed.notificationId);
  assert.equal(repaired.length,1); assert.ok(repaired[0].readAt); pass('Repeated matching preserves one notification and its read state');
  const loanId=randomUUID(); loanIds.push(loanId);
  await call('/loans','borrower',{loanId,copyId:fresh.copyId,pickupDate:today,dueDate:until},201);
  await call(`/loans/${loanId}/approve`,'owner',{});
  assert.equal((await inbox('borrower')).find(item=>item.notificationId===streamed.notificationId).available,false);
  await call(`/loans/${loanId}/cancel`,'borrower',{}); pass('Inbox rechecks live availability and does not promise reserved copies');
  await call(`/wishes/${watching.wishId}/close`,'borrower',{});
  const afterClose=await copy();
  await new Promise(resolve=>setTimeout(resolve,3500));
  const closedInbox=await inbox('borrower');
  assert.ok(!closedInbox.some(item=>item.wishId===watching.wishId && item.copyId===afterClose.copyId));
  assert.equal(closedInbox.find(item=>item.notificationId===streamed.notificationId).wishOpen,false); pass('Closed wishes stop new matches and deactivate old alerts');
  await call(`/wishes/${watching.wishId}/reopen`,'borrower',{});
  await waitFor(async()=> (await inbox('borrower')).find(item=>item.wishId===watching.wishId && item.copyId===afterClose.copyId)); pass('Reopening checks existing copies again');
  const cursor=Buffer.from(JSON.stringify({wishId:watching.wishId,userId:'someone-else',createdAt:'now'})).toString('base64url');
  await call(`/me/wishes?cursor=${cursor}`,'borrower',undefined,400); pass('Foreign wishlist cursors are rejected');
} finally {
  // Close before removal so in-flight stream deliveries cannot create more alerts.
  for(const wishId of wishIds) { try { aws(['dynamodb','update-item','--table-name',tables.wishes,'--key',JSON.stringify({wishId:{S:wishId}}),'--update-expression','SET #s = :closed','--expression-attribute-names',JSON.stringify({'#s':'status'}),'--expression-attribute-values',JSON.stringify({':closed':{S:'CLOSED'}})]); } catch {cleanupErrors.push('close wish');} }
  const remove=(name,key,value)=>{try{aws(['dynamodb','delete-item','--table-name',tables[name],'--key',JSON.stringify({[key]:{S:value}})]);}catch{cleanupErrors.push(name);}};
  for(const loanId of loanIds) remove('loans','loanId',loanId);
  for(const copyId of copies) remove('books','copyId',copyId);
  let cursor;
  do { const page=aws(['dynamodb','scan','--table-name',tables.notifications,...(cursor?['--exclusive-start-key',JSON.stringify(cursor)]:[])]); for(const item of page.Items??[]) if(wishIds.has(item.wishId?.S)) remove('notifications','notificationId',item.notificationId.S); cursor=page.LastEvaluatedKey; } while(cursor);
  for(const wishId of wishIds) remove('wishes','wishId',wishId);
  await signOut();
  try { await cleanupLoanAlerts(stack, loanIds); } catch { cleanupErrors.push('alerts and schedules'); }
  await writeFile(new URL('../artifacts/discovery-verification.json',import.meta.url),JSON.stringify({checkedAt:new Date().toISOString(),passed,cleanupComplete:!cleanupErrors.length,cleanupErrors},null,2));
  if(cleanupErrors.length) throw new Error('Discovery cleanup needs attention.');
  console.log('Temporary discovery wishes, matches, copies and loan removed. Demo accounts retained.');
}
