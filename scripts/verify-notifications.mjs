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
const file = new URL('../artifacts/notification-fixtures.json', import.meta.url);
const reportFile = new URL('../artifacts/notifications-verification.json', import.meta.url);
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
  console.log('Removed isolated notification fixtures and schedules.');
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
  await call('/books', 'owner', { copyId, title: `Notification verification · ${label}`, author: 'Winter Shelf verification', category: 'Other', condition: 'Temporary verification fixture.', pickupLocation: 'Demo campus library', availableFrom: today, availableUntil: due }, 201);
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
let success = false;
try {
  const demo = JSON.parse(await readFile(new URL('../.env.demo', import.meta.url), 'utf8')); assert.equal(demo.pool, stack.UserPoolId);
  for (const account of demo.accounts) { await signOut(); assert.ok((await signIn({ username: account.email, password: account.password })).isSignedIn); tokens[account.role] = (await fetchAuthSession()).tokens.accessToken.toString(); }
  await call('/me/alerts', undefined, undefined, 401); pass('Activity endpoints require sign-in');
  let arranged = await reservation('pickup'); const borrowing = await pickup(await reservation('return tomorrow'));
  const returned = await pickup(await reservation('return before reminder'));
  const first = (await until(async () => (await alerts('owner', arranged.loanId)).find(row => row.kind === 'REQUEST_RECEIVED'), 'owner request alert'));
  await call(`/alerts/${first.notificationId}/read`, 'borrower', {}, 404);
  await call(`/me/alerts?cursor=${encodeURIComponent(Buffer.from(JSON.stringify({ userId: 'other', notificationId: 'id', createdAt: 'date' })).toString('base64url'))}`, 'borrower', undefined, 400);
  pass('Request/approval alerts are private; foreign read IDs and cursors are rejected');
  arranged = (await call(`/loans/${arranged.loanId}/pickup-proposal`, 'borrower', { proposalId: randomUUID(), expectedVersion: 0, at: new Date(Date.now() + 30 * 60000).toISOString(), location: 'Demo library front desk', note: 'Notification verification' })).loan;
  const pending = await until(async () => (await alerts('owner', arranged.loanId)).find(row => row.kind === 'PICKUP_PROPOSED' && row.current), 'proposal alert'); assert.equal(pending.planVersion, 1);
  arranged = (await call(`/loans/${arranged.loanId}/pickup-agreement`, 'owner', { proposalId: arranged.pickupPlan.proposalId, expectedVersion: 1 })).loan;
  await until(async () => (await alerts('borrower', arranged.loanId)).find(row => row.kind === 'PICKUP_CONFIRMED' && row.current), 'confirmation alert');
  assert.equal((await alerts('owner', arranged.loanId)).find(row => row.kind === 'PICKUP_PROPOSED').current, false); pass('Proposal and confirmation reach the other reader; superseded updates become inactive');
  const pickupJob = await until(() => schedule(arranged, 'pickup_reminder'), 'pickup schedule'); const dueJob = await until(() => schedule(borrowing, 'due_soon'), 'due-soon schedule');
  assert.equal(pickupJob.ActionAfterCompletion, 'DELETE'); assert.equal(dueJob.FlexibleTimeWindow.Mode, 'OFF');
  await until(() => schedule(returned, 'due_soon'), 'early-return schedule');
  await call(`/loans/${returned.loanId}/return`, 'owner', {});
  await until(async () => !(await schedule(returned, 'due_soon')) && !(await schedule(returned, 'due_today')) && !(await schedule(returned, 'overdue')), 'return schedule deletion');
  pass('AWS creates one-time pickup/return jobs and removes pending jobs after a return');
  console.log('Waiting for real EventBridge Scheduler delivery; no manual invocation has occurred.');
  const dueAlert = await until(async () => (await alerts('borrower', borrowing.loanId)).find(row => row.kind === 'DUE_SOON'), 'real due reminder', 300000);
  await until(async () => (await alerts('borrower', arranged.loanId)).some(row => row.kind === 'PICKUP_REMINDER') && (await alerts('owner', arranged.loanId)).some(row => row.kind === 'PICKUP_REMINDER'), 'real pickup reminder', 120000);
  assert.equal((await alerts('owner', borrowing.loanId)).some(row => row.kind === 'DUE_SOON'), false);
  assert.equal((await alerts('borrower', returned.loanId)).some(row => row.kind === 'DUE_SOON'), false);
  pass('Real scheduled reminders arrive: pickup to both readers, upcoming return to borrower; early return is suppressed');
  await call(`/alerts/${dueAlert.notificationId}/read`, 'borrower', {});
  const readAt = (await alerts('borrower', borrowing.loanId)).find(row => row.notificationId === dueAlert.notificationId).readAt;
  assert.ok(readAt); assert.deepEqual(await invoke(JSON.parse(dueJob.Target.Input)), { delivered: false });
  const repeats = (await alerts('borrower', borrowing.loanId)).filter(row => row.kind === 'DUE_SOON'); assert.equal(repeats.length, 1); assert.equal(repeats[0].readAt, readAt);
  pass('Delivery retries do not duplicate a reminder or reset its read state');
  const oldInput = JSON.parse(pickupJob.Target.Input);
  arranged = (await call(`/loans/${arranged.loanId}/pickup-proposal`, 'owner', { proposalId: randomUUID(), expectedVersion: 2, at: new Date(Date.now() + 40 * 60000).toISOString(), location: 'Demo library east entrance' })).loan;
  assert.deepEqual(await invoke(oldInput), { delivered: false });
  arranged = (await call(`/loans/${arranged.loanId}/pickup-agreement`, 'borrower', { proposalId: arranged.pickupPlan.proposalId, expectedVersion: 3 })).loan;
  await pickup(arranged); await call(`/loans/${arranged.loanId}/return`, 'owner', {});
  await call(`/loans/${borrowing.loanId}/return`, 'owner', {}); assert.deepEqual(await invoke(JSON.parse(dueJob.Target.Input)), { delivered: false });
  await call(`/loans/${borrowing.loanId}/return`, 'owner', {});
  const updates = await until(async () => { const all = await alerts('borrower', borrowing.loanId); return all.some(row => row.kind === 'RETURN_CONFIRMED') && all; }, 'return alert');
  assert.equal(updates.find(row => row.kind === 'DUE_SOON').current, false); assert.equal(updates.filter(row => row.kind === 'RETURN_CONFIRMED').length, 1);
  assert.ok(!JSON.stringify(updates).includes('pickupCode')); pass('Rescheduling invalidates an old pickup job; complete pickup/return suppresses stale reminders and omits code secrets');
  const cancelled = await reservation('cancelled'); await call(`/loans/${cancelled.loanId}/cancel`, 'borrower', {});
  await until(async () => (await alerts('owner', cancelled.loanId)).some(row => row.kind === 'RESERVATION_CANCELLED'), 'cancel alert');
  pass('Cancellation alerts reach the other party');
  success = true;
} finally {
  await signOut(); const keep = success && process.argv.includes('--keep'); let cleanupError;
  if (!keep) try { await cleanup(); } catch (error) { cleanupError = error.code ?? error.name; console.error('Fixture cleanup needs retry:', cleanupError); }
  await writeFile(reportFile, JSON.stringify({ checkedAt: new Date().toISOString(), passed, success, cleanupComplete: !keep && !cleanupError, cleanupError }, null, 2));
  if (keep) console.log('Kept isolated returned/cancelled fixtures for browser verification. Run with --cleanup afterwards.');
}
