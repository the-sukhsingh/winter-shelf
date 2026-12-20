import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, DeleteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { SchedulerClient, GetScheduleCommand } from '@aws-sdk/client-scheduler';
import { cleanupLoanAlerts } from './cleanup-loan-alerts.mjs';
const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
const file = new URL('../artifacts/extension-fixtures.json', import.meta.url);
const reportFile = new URL('../artifacts/extensions-verification.json', import.meta.url);
const aws = args => JSON.parse(execFileSync('aws', [...args, '--region', stack.Region, '--output', 'json', '--no-cli-pager', '--cli-connect-timeout', '10', '--cli-read-timeout', '30'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim() || '{}');
const resources = aws(['cloudformation', 'list-stack-resources', '--stack-name', 'WinterShelf']).StackResourceSummaries;
const table = prefix => resources.find(row => row.ResourceType === 'AWS::DynamoDB::Table' && row.LogicalResourceId.startsWith(prefix)).PhysicalResourceId;
const tables = { loans: table('Loans'), books: table('BookCopies'), journey: table('BookJourney'), alerts: table('Alerts') };
const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: stack.Region }));
const scheduler = new SchedulerClient({ region: stack.Region });
const retryNetwork = async action => { for (let attempt = 0; ; attempt++) { try { return await action(); } catch (error) { const code = error.code ?? error.cause?.code; if (attempt >= 4 || !['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)) throw error; await new Promise(resolve => setTimeout(resolve, 1500)); } } };
const sendDb = db.send.bind(db); db.send = command => retryNetwork(() => sendDb(command));
const sendScheduler = scheduler.send.bind(scheduler); scheduler.send = command => retryNetwork(() => sendScheduler(command));
let fixture = { loanIds: [], copyIds: [] }; const passed = []; const tokens = {};
const save = () => writeFile(file, JSON.stringify(fixture, null, 2));
const pass = text => { passed.push(text); console.log(`PASS ${text}`); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function cleanup() {
  for (const loanId of fixture.loanIds) await db.send(new DeleteCommand({ TableName: tables.loans, Key: { loanId } }));
  for (const copyId of fixture.copyIds) {
    const entries = await db.send(new QueryCommand({ TableName: tables.journey, KeyConditionExpression: 'copyId = :copy', ExpressionAttributeValues: { ':copy': copyId }, ConsistentRead: true }));
    for (const entry of entries.Items ?? []) await db.send(new DeleteCommand({ TableName: tables.journey, Key: { copyId, entryId: entry.entryId } }));
    await db.send(new DeleteCommand({ TableName: tables.books, Key: { copyId } }));
  }
  await cleanupLoanAlerts(stack, fixture.loanIds);
  console.log('Removed isolated extension fixtures and schedules.');
}
if (process.argv.includes('--cleanup')) { fixture = JSON.parse(await readFile(file, 'utf8')); await cleanup(); const report = JSON.parse(await readFile(reportFile, 'utf8').catch(() => '{}')); await writeFile(reportFile, JSON.stringify({ ...report, cleanupComplete: true }, null, 2)); process.exit(0); }
Amplify.configure({ Auth: { Cognito: { userPoolId: stack.UserPoolId, userPoolClientId: stack.UserPoolClientId } } });
const date = when => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(when);
const today = date(new Date()), due = date(new Date(Date.now() + 86400000));
async function call(path, role, body, expected = 200) {
  const result = await retryNetwork(() => fetch(`${stack.ApiUrl}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(role ? { Authorization: `Bearer ${tokens[role]}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) }));
  const data = await result.json(); assert.equal(result.status, expected, `${path}: ${result.status} ${data.message ?? ''}`); return data;
}
async function alerts(role, loanId) {
  let cursor; const all = [];
  do { const page = await call(`/me/alerts${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, role); all.push(...page.alerts); cursor = page.nextCursor; } while (cursor);
  return loanId ? all.filter(item => item.loanId === loanId) : all;
}
async function until(fn, message, limit = 240000) { const start = Date.now(); while (Date.now() - start < limit) { const result = await fn(); if (result) return result; await sleep(5000); } throw new Error(`Timed out: ${message}`); }
async function reservation(label) {
  const copyId = randomUUID(), loanId = randomUUID(); fixture.copyIds.push(copyId); fixture.loanIds.push(loanId); await save();
  await call('/books', 'owner', { copyId, title: `Extension verification · ${label}`, author: 'Winter Shelf verification', category: 'Other', condition: 'Temporary verification fixture.', pickupLocation: 'Demo campus library', availableFrom: today, availableUntil: date(new Date(Date.now() + 8 * 86400000)) }, 201);
  await call('/loans', 'borrower', { loanId, copyId, pickupDate: today, dueDate: due }, 201);
  return (await call(`/loans/${loanId}/approve`, 'owner', {})).loan;
}
async function pickup(loan) { const { code } = await call(`/loans/${loan.loanId}/pickup-code`, 'borrower', {}); return (await call(`/loans/${loan.loanId}/pickup`, 'owner', { code })).loan; }
const schedule = async (loan, kind) => { try { return await scheduler.send(new GetScheduleCommand({ Name: `ws-${loan.loanId}-${kind}`, GroupName: stack.ReminderScheduleGroup })); } catch (e) { if (e.name === 'ResourceNotFoundException') return null; throw e; } };
async function invoke(input) {
  const payload = new URL('../artifacts/reminder-test-input.json', import.meta.url), output = new URL('../artifacts/reminder-test-output.json', import.meta.url);
  await writeFile(payload, JSON.stringify(input)); const { fileURLToPath } = await import('node:url');
  const result = aws(['lambda', 'invoke', '--function-name', stack.ReminderWorkerArn, '--payload', `fileb://${fileURLToPath(payload)}`, fileURLToPath(output)]); assert.ok(!result.FunctionError); return JSON.parse(await readFile(output, 'utf8'));
}
const after = days => date(new Date(Date.now()+days*86400000));
const detail = async loanId => (await call(`/loans/${loanId}`,'borrower')).loan;
const propose = async (loan, days=3) => (await call(`/loans/${loan.loanId}/extension-request`,'borrower',{requestId:randomUUID(),expectedVersion:loan.extensionVersion??0,requestedDueDate:after(days),reason:'A few more pages to finish.'})).loan;
const decide = async (loan, approve=true) => (await call(`/loans/${loan.loanId}/${approve?'extension-approve':'extension-decline'}`,'owner',{requestId:loan.extension.requestId,expectedVersion:loan.extensionVersion})).loan;
let success=false;
try {
  const demo=JSON.parse(await readFile(new URL('../.env.demo',import.meta.url),'utf8')); assert.equal(demo.pool,stack.UserPoolId);
  for(const account of demo.accounts){await signOut();assert.ok((await signIn({username:account.email,password:account.password})).isSignedIn);tokens[account.role]=(await fetchAuthSession()).tokens.accessToken.toString();}
  let active=await reservation('complete flow');
  const basic={requestId:randomUUID(),expectedVersion:0,requestedDueDate:after(3),reason:''};
  await call(`/loans/${active.loanId}/extension-request`,undefined,basic,401);
  await call(`/loans/${active.loanId}/extension-request`,'borrower',basic,409);
  active=await pickup(active);
  await call(`/loans/${active.loanId}/extension-request`,'owner',basic,403);
  for(const patch of [{requestedDueDate:due},{requestedDueDate:after(9)},{requestedDueDate:'2026-02-30'},{reason:'x'.repeat(301)},{ownerId:'forged'}]) await call(`/loans/${active.loanId}/extension-request`,'borrower',{...basic,...patch},400);
  pass('Extensions require authentication, the borrower, a borrowed copy and valid later dates within availability');
  const oldJob=await until(()=>schedule(active,'due_soon'),'original return reminder');
  let pending=await propose(active); assert.equal(pending.dueDate,due); assert.equal(pending.extension.state,'PENDING');
  await call(`/loans/${pending.loanId}/extension-request`,'borrower',{requestId:randomUUID(),expectedVersion:1,requestedDueDate:after(4),reason:''},409);
  await call(`/loans/${pending.loanId}/extension-approve`,'borrower',{requestId:pending.extension.requestId,expectedVersion:1},403);
  await until(async()=>(await alerts('owner',pending.loanId)).some(row=>row.kind==='EXTENSION_REQUESTED'&&row.current),'extension owner alert');
  let declined=await decide(pending,false); assert.equal(declined.dueDate,due); assert.equal(declined.extension.state,'DECLINED');
  await until(async()=>(await alerts('borrower',declined.loanId)).some(row=>row.kind==='EXTENSION_DECLINED'&&row.current),'decline borrower alert');
  assert.equal(JSON.parse((await schedule(active,'due_today')).Target.Input).expectedDueDate,due);
  pass('One pending request is enforced; owner decline keeps the deadline and reminders unchanged and notifies the borrower');
  pending=await propose(declined,3);
  await call(`/loans/${pending.loanId}/extension-approve`,'owner',{requestId:declined.extension.requestId,expectedVersion:declined.extensionVersion},409);
  const body={requestId:pending.extension.requestId,expectedVersion:pending.extensionVersion,requestedDueDate:pending.extension.requestedDueDate,reason:pending.extension.reason};
  assert.equal((await call(`/loans/${pending.loanId}/extension-request`,'borrower',body)).loan.extensionVersion,pending.extensionVersion);
  let approved=await decide(pending); assert.equal(approved.dueDate,after(3));assert.equal(approved.originalDueDate,due);assert.equal(approved.extension.state,'APPROVED');
  for(const kind of ['due_soon','due_today','overdue'])await until(async()=>{const job=await schedule(approved,kind);return job&&JSON.parse(job.Target.Input).expectedDueDate===approved.dueDate;},`rescheduled ${kind}`);
  assert.deepEqual(await invoke(JSON.parse(oldJob.Target.Input)),{delivered:false});
  assert.equal((await call('/loans','borrower',{loanId:active.loanId,copyId:active.copyId,pickupDate:today,dueDate:due})).loan.dueDate,approved.dueDate);
  pass('Approval changes the due date atomically, preserves request replay, reschedules all three reminders and suppresses the old job');
  const notice=await until(async()=>(await alerts('borrower',approved.loanId)).find(row=>row.kind==='EXTENSION_APPROVED'&&row.current),'approval alert');
  await call(`/alerts/${notice.notificationId}/read`,'borrower',{});const readAt=(await alerts('borrower',approved.loanId)).find(row=>row.notificationId===notice.notificationId).readAt;
  await call(`/loans/${approved.loanId}/extension-approve`,'owner',{requestId:pending.extension.requestId,expectedVersion:pending.extensionVersion});
  const notices=(await alerts('borrower',approved.loanId)).filter(row=>row.kind==='EXTENSION_APPROVED');assert.equal(notices.length,1);assert.equal(notices[0].readAt,readAt);
  pass('Repeated requests and decisions are idempotent and preserve notification read state');
  const concurrent=await Promise.all([3,4].map(days=>call(`/loans/${approved.loanId}/extension-request`,'borrower',{requestId:randomUUID(),expectedVersion:approved.extensionVersion,requestedDueDate:after(days+2),reason:'Concurrent request'}).catch(error=>error)));
  assert.equal(concurrent.filter(row=>!(row instanceof Error)).length,1); assert.ok(concurrent.filter(row=>row instanceof Error).every(error=>error.actual===409));
  pending=await detail(approved.loanId);assert.equal(pending.extensionVersion,approved.extensionVersion+1);
  const decisionBody={requestId:pending.extension.requestId,expectedVersion:pending.extensionVersion};
  const decisions=await Promise.all(['extension-approve','extension-decline'].map(action=>call(`/loans/${pending.loanId}/${action}`,'owner',decisionBody).catch(error=>error)));
  assert.equal(decisions.filter(row=>!(row instanceof Error)).length,1); assert.ok(decisions.filter(row=>row instanceof Error).every(error=>error.actual===409));approved=await detail(approved.loanId);assert.equal(approved.extensionVersion,pending.extensionVersion+1);
  pass('Competing borrower requests and opposing owner decisions each have one winner');
  const returned=(await call(`/loans/${approved.loanId}/return`,'owner',{})).loan;assert.equal(returned.status,'RETURNED');
  await call(`/loans/${returned.loanId}/extension-request`,'borrower',{requestId:randomUUID(),expectedVersion:returned.extensionVersion,requestedDueDate:after(7),reason:''},409);
  const all=await alerts('borrower',returned.loanId);assert.ok(all.filter(row=>row.kind.startsWith('EXTENSION_')).every(row=>!row.current));
  assert.equal((await call(`/books/${returned.copyId}`,'borrower')).book.status,'AVAILABLE');
  pass('Return closes extension actions and makes prior extension alerts inactive while releasing the copy');
  const race=await propose(await pickup(await reservation('return race')));
  const raceResults=await Promise.all([decide(race).catch(error=>error),call(`/loans/${race.loanId}/return`,'owner',{}).catch(error=>error)]);
  assert.ok(raceResults.filter(row=>row instanceof Error).every(error=>error.actual===409));
  const end=await detail(race.loanId);assert.ok(raceResults.some(row=>!(row instanceof Error)));if(end.status==='BORROWED')await call(`/loans/${end.loanId}/return`,'owner',{});
  assert.equal((await detail(race.loanId)).status,'RETURNED');assert.equal((await call(`/books/${race.copyId}`,'borrower')).book.status,'AVAILABLE');
  await call(`/loans/${race.loanId}/extension-approve`,'owner',{requestId:randomUUID(),expectedVersion:99},409);
  pass('An approval racing return cannot modify a completed loan or corrupt copy availability');
  if(process.argv.includes('--keep')){const browser=await pickup(await reservation('browser walkthrough'));fixture.browserLoanId=browser.loanId;await save();}
  success=true;
}finally{
  await signOut();const keep=success&&process.argv.includes('--keep');let cleanupError;
  if(!keep)try{await cleanup();}catch(error){cleanupError=error.code??error.name;console.error('Fixture cleanup needs retry:',cleanupError);}
  await writeFile(reportFile,JSON.stringify({checkedAt:new Date().toISOString(),passed,success,cleanupComplete:!keep&&!cleanupError,cleanupError},null,2));
  if(keep)console.log('Kept isolated extension fixtures for browser testing; run --cleanup afterwards.');
}
