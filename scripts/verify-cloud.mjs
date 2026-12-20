import { cleanupLoanAlerts } from './cleanup-loan-alerts.mjs';
// Live integration checks against an already-deployed stack. Uses temporary,
// administrator-created test identities; this does not verify email signup.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';

const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
if (!stack?.ApiUrl || !stack?.UserPoolId || !stack?.PhotosBucket) throw new Error('Deploy the stack before running live checks.');
const region = stack.Region;
const runId = randomUUID();
const copyId = randomUUID();
const testUsers = [];
const loanIds = new Set();
let photoKey;
let listingCreated = false;
let locationWishId;
const matchIds = new Set();
const passed = [];
async function fetchNetwork(url, options = {}) {
  for (let attempt = 0; ; attempt++) {
    try { return await globalThis.fetch(url, options); }
    catch (error) {
      // Only retry connection establishment failures: no request body reached
      // AWS, so this cannot duplicate an already-committed mutation.
      const code = error.cause?.code;
      if (attempt >= 2 || !['UND_ERR_CONNECT_TIMEOUT', 'ENOTFOUND', 'EAI_AGAIN'].includes(code)) throw error;
      if (options.signal?.aborted) throw error;
      await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
}
const aws = args => {
  try {
    const output = execFileSync('aws', [...args, '--region', region, '--output', 'json', '--no-cli-pager'], { encoding: 'utf8', env: { ...process.env, AWS_CLI_OUTPUT_ENCODING: 'UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    return output.trim() ? JSON.parse(output) : {};
  } catch {
    // CLI stderr may include request details. Never print test credentials.
    throw new Error(`AWS CLI operation failed: ${args[0]} ${args[1]}`);
  }
};
const resources = aws(['cloudformation', 'list-stack-resources', '--stack-name', 'WinterShelf']).StackResourceSummaries;
const tableName = prefix => resources.find(r => r.LogicalResourceId.startsWith(prefix) && r.ResourceType === 'AWS::DynamoDB::Table')?.PhysicalResourceId;
const usersTable = tableName('Users');
const booksTable = tableName('BookCopies');
const loansTable = tableName('Loans');
const wishesTable = tableName('Wishes');
const matchesTable = tableName('Notifications');
assert.ok(usersTable && booksTable && loansTable, 'Expected Day 2 stack tables');
Amplify.configure({ Auth: { Cognito: { userPoolId: stack.UserPoolId, userPoolClientId: stack.UserPoolClientId } } });
const record = name => { passed.push(name); console.log(`PASS ${name}`); };
async function call(path, { token, method = 'GET', body, expected = 200 } = {}) {
  const result = await fetchNetwork(`${stack.ApiUrl}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
  const data = await result.json();
  assert.equal(result.status, expected, `${method} ${path}: ${result.status} ${data.message ?? ''}`);
  return data;
}
async function identity(label) {
  const username = `winter-shelf-${label}-${runId}@example.invalid`;
  const password = `Ws1!${randomBytes(24).toString('base64url')}`;
  aws(['cognito-idp', 'admin-create-user', '--user-pool-id', stack.UserPoolId, '--username', username, '--message-action', 'SUPPRESS', '--user-attributes', JSON.stringify([{ Name: 'email', Value: username }, { Name: 'email_verified', Value: 'true' }])]);
  const identity = { username };
  testUsers.push(identity);
  aws(['cognito-idp', 'admin-set-user-password', '--user-pool-id', stack.UserPoolId, '--username', username, '--password', password, '--permanent']);
  await signOut();
  const result = await signIn({ username, password });
  assert.ok(result.isSignedIn, 'SRP sign-in should complete');
  const session = await fetchAuthSession();
  identity.userId = String(session.tokens.accessToken.payload.sub);
  return { token: session.tokens.accessToken.toString(), userId: identity.userId };
}
try {
  await call('/books', { expected: 401 });
  record('API rejects unauthenticated catalog access');
  const owner = await identity('owner');
  record('Cognito SRP sign-in and access-token authorization');
  assert.equal((await call('/me', { token: owner.token })).profile, null);
  await call('/me', { token: owner.token, method: 'PUT', body: { location: {state:'Maharashtra',city:'Mumbai',area:'Andheri'}, displayName: 'Live verification reader' } });
  assert.equal((await call('/me', { token: owner.token })).profile.displayName, 'Live verification reader');
  record('Profile persisted and read from DynamoDB');
  const preflight = await fetchNetwork(`${stack.ApiUrl}/uploads/presign`, { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:5173', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } });
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173');
  record('API browser CORS preflight');
  await call('/uploads/presign', { token: owner.token, method: 'POST', body: { contentType: 'image/svg+xml' }, expected: 400 });
  record('Unsupported photo type rejected');
  const upload = await call('/uploads/presign', { token: owner.token, method: 'POST', body: { contentType: 'image/png' } });
  photoKey = upload.key;
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6SgAAAABJRU5ErkJggg==', 'base64');
  const form = new FormData();
  for (const [key, value] of Object.entries(upload.fields)) form.append(key, value);
  form.append('file', new Blob([image], { type: 'image/png' }), 'verification.png');
  const uploadResult = await fetchNetwork(upload.url, { method: 'POST', headers: { Origin: 'http://127.0.0.1:5173' }, body: form, signal: AbortSignal.timeout(30000) });
  assert.equal(uploadResult.status, 204, 'Presigned S3 upload');
  assert.equal(uploadResult.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173');
  record('Private S3 photo upload with browser CORS');
  const start = new Date();
  const end = new Date(start.getTime() + 14 * 86400000);
  const listing = { copyId, title: 'Winter Shelf live integration test', author: 'Verification fixture', category: 'Other', condition: 'Temporary test copy; removed after verification.', pickupLocation: 'Campus library', availableFrom: start.toISOString().slice(0, 10), availableUntil: end.toISOString().slice(0, 10), photoKey };
  const created = await call('/books', { token: owner.token, method: 'POST', body: listing, expected: 201 });
  listingCreated = true;
  assert.equal(created.book.ownerId, owner.userId);
  assert.equal(created.book.photoKey, photoKey);
  const detail = await call(`/books/${copyId}`, { token: owner.token });
  assert.equal(detail.book.title, listing.title);
  record('Book listing persisted with authenticated ownership');
  const photo = await fetchNetwork(detail.book.photoUrl);
  assert.equal(photo.status, 200);
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), image);
  const unsigned = new URL(detail.book.photoUrl); unsigned.search = '';
  assert.equal((await fetchNetwork(unsigned)).status, 403);
  record('Signed photo reads succeed; unsigned reads are denied');
  await call('/books', { token: owner.token, method: 'POST', body: listing, expected: 409 });
  record('Duplicate listing prevented');
  const reader = await identity('reader');
  assert.equal((await call(`/books/${copyId}`, { token: reader.token })).book.ownerId, owner.userId);
  assert.equal((await call('/me/books', { token: reader.token })).books.length, 0);
  await call('/me', { token: reader.token, method: 'PUT', body: { location: {state:'Maharashtra',city:'Mumbai',area:'Andheri'}, displayName: 'Second verification reader' } });
  await call('/books', { token: reader.token, method: 'POST', body: { ...listing, copyId: randomUUID() }, expected: 403 });
  record('Second reader can view listing but cannot claim its photo or ownership');
  // Query the catalog after the detail checks to allow normal GSI propagation.
  let cursor;
  let found = false;
  do {
    const page = await call(`/books?state=Maharashtra&city=Mumbai${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token: reader.token });
    found ||= page.books.some(book => book.copyId === copyId);
    cursor = page.nextCursor;
  } while (cursor && !found);
  assert.ok(found, 'Listing visible in campus catalog');
  record('Second reader discovers listing in city catalog');
  async function catalogHas(query) {
    let cursor;
    do {
      const page = await call(`/books?${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, {token:reader.token});
      if (page.books.some(book => book.copyId === copyId)) return true;
      cursor = page.nextCursor;
    } while (cursor);
    return false;
  }
  assert.equal(await catalogHas('state=Maharashtra'), true);
  assert.equal(await catalogHas('state=Maharashtra&city=mumbai&area=andheri'), true);
  assert.equal(await catalogHas('state=Maharashtra&city=Pune'), false);
  assert.equal(await catalogHas('state=Maharashtra&city=Mumbai&area=Bandra'), false);
  assert.equal(await catalogHas('state=Punjab'), false);
  await call('/books?state=Maharashtra&area=Andheri', {token:reader.token, expected:400});
  record('State-wide discovery, normalized city/area narrowing and geographic exclusions');
  await call(`/books/${copyId}/location`, {token:reader.token,method:'PUT',body:{state:'Punjab',city:'Ludhiana'},expected:409});
  const located = await call(`/books/${copyId}/location`, {token:owner.token,method:'PUT',body:{state:'Maharashtra',city:'Mumbai',area:'Andheri'}});
  assert.equal(located.book.location.area, 'Andheri');
  await call('/me', {token:owner.token,method:'PUT',body:{displayName:'Live verification reader',location:{state:'Punjab',city:'Ludhiana'}}});
  assert.deepEqual((await call(`/books/${copyId}`,{token:reader.token})).book.location,{state:'Maharashtra',city:'Mumbai',area:'Andheri'});
  await call('/me', {token:reader.token,method:'PUT',body:{displayName:'Second verification reader',location:{state:'Maharashtra',city:'Pune'}}});
  record('Owner-only copy location updates and profile moves preserve listing location; borrower lives in another city');
  const wish = (await call('/wishes', {token:reader.token,method:'POST',body:{title:listing.title,author:listing.author,note:'Temporary location verification.'},expected:201})).wish;
  locationWishId = wish.wishId;
  assert.equal(wish.location.city,'Pune');
  const myMatches = async () => { const rows = (await call('/me/notifications',{token:reader.token})).notifications.filter(row => row.wishId === locationWishId); for (const row of rows) matchIds.add(row.notificationId); return rows; };
  assert.equal((await myMatches()).some(row => row.copyId === copyId),false);
  await call(`/books/${copyId}/location`,{token:owner.token,method:'PUT',body:{state:'Maharashtra',city:'Pune'}});
  let matched = false;
  for (let attempt=0; attempt<15 && !matched; attempt++) {
    await call('/me/wishes',{token:reader.token});
    matched = (await myMatches()).some(row => row.copyId === copyId && row.available);
    if (!matched) await new Promise(resolve=>setTimeout(resolve,1000));
  }
  assert.ok(matched,'Wish matches after the physical copy moves into the requested city');
  const board = await call('/wishes?state=Maharashtra&city=Pune',{token:reader.token});
  assert.ok(board.wishes.some(row => row.wishId === locationWishId));
  await call(`/books/${copyId}/location`,{token:owner.token,method:'PUT',body:{state:'Maharashtra',city:'Mumbai',area:'Andheri'}});
  assert.equal((await myMatches()).find(row=>row.copyId===copyId)?.available,false);
  record('City wish board and location-specific match notifications follow the physical copy location');


  const third = await identity('third');
  await call('/me', { token: third.token, method: 'PUT', body: { location: {state:'Maharashtra',city:'Mumbai',area:'Andheri'}, displayName: 'Third verification reader' } });
  const pickupDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const dueDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const requestFor = async (token, dates = { pickupDate, dueDate }) => {
    const loanId = randomUUID(); loanIds.add(loanId);
    const body = { loanId, copyId, ...dates };
    const result = await call('/loans', { token, method: 'POST', body, expected: 201 });
    return { ...result.loan, input: body };
  };
  const loanAction = (loanId, action, token, expected = 200) => call(`/loans/${loanId}/${action}`, { token, method: 'POST', body: {}, expected });
  await call('/loans', { token: owner.token, method: 'POST', body: { loanId: randomUUID(), copyId, pickupDate, dueDate }, expected: 400 });
  await call('/loans', { token: reader.token, method: 'POST', body: { loanId: randomUUID(), copyId, pickupDate: '2000-01-01', dueDate }, expected: 400 });
  record('Self-borrowing and past pickup dates rejected');
  const firstLoan = await requestFor(reader.token);
  const secondLoan = await requestFor(third.token);
  assert.equal((await call('/loans', { token: reader.token, method: 'POST', body: firstLoan.input })).loan.loanId, firstLoan.loanId);
  assert.equal((await call(`/books/${copyId}`, { token: owner.token })).book.status, 'AVAILABLE');
  record('Requests remain pending without reserving; request ID replays are idempotent');
  await loanAction(firstLoan.loanId, 'approve', reader.token, 403);
  await loanAction(firstLoan.loanId, 'cancel', third.token, 404);
  await call(`/loans/${firstLoan.loanId}`, { token: third.token, expected: 404 });
  record('Only the owner approves; unrelated readers cannot read or cancel a loan');
  const race = await Promise.all([firstLoan, secondLoan].map(async loan => {
    const response = await fetchNetwork(`${stack.ApiUrl}/loans/${loan.loanId}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` }, body: '{}', signal: AbortSignal.timeout(30000) });
    return { loan, status: response.status, body: await response.json() };
  }));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  const winner = race.find(r => r.status === 200).loan;
  const loser = race.find(r => r.status === 409).loan;
  const reserved = (await call(`/books/${copyId}`, { token: owner.token })).book;
  assert.equal(reserved.status, 'RESERVED'); assert.equal(reserved.activeLoanId, winner.loanId);
  assert.equal((await call(`/loans/${winner.loanId}`, { token: owner.token })).loan.status, 'APPROVED');
  assert.equal((await call(`/loans/${loser.loanId}`, { token: owner.token })).loan.status, 'REQUESTED');
  record('Concurrent approvals produce exactly one winner and one 409; copy and loans agree');
  await loanAction(winner.loanId, 'approve', owner.token);
  await loanAction(winner.loanId, 'decline', owner.token, 409);
  const tokenFor = loan => loan.borrowerId === reader.userId ? reader.token : third.token;
  await loanAction(loser.loanId, 'cancel', tokenFor(loser));
  assert.equal((await call(`/books/${copyId}`, { token: owner.token })).book.activeLoanId, winner.loanId);
  record('Cancelling a pending loser cannot release the winning reservation');
  await loanAction(winner.loanId, 'cancel', tokenFor(winner));
  const released = (await call(`/books/${copyId}`, { token: owner.token })).book;
  assert.equal(released.status, 'AVAILABLE'); assert.equal(released.activeLoanId, undefined);
  record('Borrower cancellation atomically releases the approved copy');
  const declined = await requestFor(reader.token);
  await loanAction(declined.loanId, 'decline', owner.token);
  assert.equal((await call(`/loans/${declined.loanId}`, { token: reader.token })).loan.status, 'DECLINED');
  assert.equal((await call(`/books/${copyId}`, { token: owner.token })).book.status, 'AVAILABLE');
  await loanAction(declined.loanId, 'approve', owner.token, 409);
  record('Owner decline preserves availability and cannot be approved later');
  const next = await requestFor(third.token);
  await loanAction(next.loanId, 'approve', owner.token);
  await loanAction(winner.loanId, 'cancel', tokenFor(winner));
  assert.equal((await call(`/books/${copyId}`, { token: owner.token })).book.activeLoanId, next.loanId);
  record('Replaying an old cancellation leaves a newer reservation untouched');
  await loanAction(next.loanId, 'cancel', owner.token);
  assert.equal((await call(`/books/${copyId}`, { token: owner.token })).book.status, 'AVAILABLE');
  record('Owner can cancel an approved reservation');
  const pending = await requestFor(reader.token);
  await loanAction(pending.loanId, 'cancel', owner.token);
  assert.equal((await call(`/loans/${pending.loanId}`, { token: reader.token })).loan.status, 'CANCELLED');
  record('Owner can cancel a pending request');
  const approvalCancellation = await requestFor(reader.token);
  const competingActions = await Promise.all([
    ['approve', owner.token], ['cancel', reader.token],
  ].map(async ([action, token]) => {
    const response = await fetchNetwork(`${stack.ApiUrl}/loans/${approvalCancellation.loanId}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}', signal: AbortSignal.timeout(30000) });
    await response.text(); assert.ok([200, 409].includes(response.status)); return response.status;
  }));
  assert.ok(competingActions.includes(200));
  const raceLoan = (await call(`/loans/${approvalCancellation.loanId}`, { token: reader.token })).loan;
  const raceCopy = (await call(`/books/${copyId}`, { token: owner.token })).book;
  if (raceLoan.status === 'APPROVED') {
    assert.equal(raceCopy.status, 'RESERVED'); assert.equal(raceCopy.activeLoanId, raceLoan.loanId);
    await loanAction(raceLoan.loanId, 'cancel', owner.token);
  } else { assert.equal(raceLoan.status, 'CANCELLED'); assert.equal(raceCopy.status, 'AVAILABLE'); assert.equal(raceCopy.activeLoanId, undefined); }
  record('Concurrent approval and cancellation keep loan and copy states consistent');
  const incoming = await call('/me/incoming', { token: owner.token });
  assert.ok(incoming.loans.some(l => l.loanId === firstLoan.loanId));
  assert.ok((await call('/me/loans', { token: reader.token })).loans.some(l => l.loanId === firstLoan.loanId));
  assert.equal((await call('/me/incoming', { token: reader.token })).loans.length, 0);
  record('Incoming and borrowing dashboards are scoped to their respective parties');

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const publicLoan = loan => {
    for (const field of ['pickupCodeHash', 'pickupCodeSalt', 'pickupCodeAttempts', 'pickupCodeIssuedAt', 'code']) assert.equal(loan[field], undefined, `${field} must stay private`);
    return loan;
  };
  const rawLoan = loanId => aws(['dynamodb', 'get-item', '--table-name', loansTable, '--key', JSON.stringify({ loanId: { S: loanId } }), '--consistent-read']).Item;
  const patchFixture = (loanId, fields) => {
    assert.ok(loanIds.has(loanId), 'Only mutate loans created by this test run.');
    const names = Object.fromEntries(Object.keys(fields).map((key, i) => [`#f${i}`, key]));
    const values = Object.fromEntries(Object.values(fields).map((value, i) => [`:v${i}`, { S: value }]));
    aws(['dynamodb', 'update-item', '--table-name', loansTable, '--key', JSON.stringify({ loanId: { S: loanId } }), '--update-expression', `SET ${Object.keys(fields).map((_, i) => `#f${i} = :v${i}`).join(', ')}`, '--expression-attribute-names', JSON.stringify(names), '--expression-attribute-values', JSON.stringify({ ...values, ':copy': { S: copyId } }), '--condition-expression', 'copyId = :copy']);
  };
  const full = await requestFor(reader.token, { pickupDate: today, dueDate });
  await loanAction(full.loanId, 'approve', owner.token);
  await loanAction(full.loanId, 'return', owner.token, 409);
  await loanAction(full.loanId, 'pickup-code', owner.token, 403);
  await loanAction(full.loanId, 'pickup-code', third.token, 404);
  await call(`/loans/${full.loanId}/pickup`, { token: reader.token, method: 'POST', body: { code: '123456' }, expected: 403 });
  record('Pickup generation is borrower-only; pickup and return confirmation are owner-only');
  const issued = await loanAction(full.loanId, 'pickup-code', reader.token);
  assert.match(issued.code, /^\d{6}$/); publicLoan(issued.loan);
  await loanAction(full.loanId, 'pickup-code', reader.token, 429);
  const storedCode = rawLoan(full.loanId);
  assert.equal(storedCode.pickupCodeHash.S.length, 64); assert.ok(storedCode.pickupCodeSalt.S); assert.equal(storedCode.code, undefined);
  publicLoan((await call(`/loans/${full.loanId}`, { token: owner.token })).loan);
  publicLoan((await call('/loans', { token: reader.token, method: 'POST', body: full.input })).loan);
  for (const loan of (await call('/me/incoming', { token: owner.token })).loans) publicLoan(loan);
  record('Pickup codes expire, are throttled, and hashes never leak through detail, lists, or request replays');
  const wrong = String((Number(issued.code) + 1) % 1000000).padStart(6, '0');
  await call(`/loans/${full.loanId}/pickup`, { token: owner.token, method: 'POST', body: { code: wrong }, expected: 400 });
  assert.equal((await call(`/books/${copyId}`, { token: owner.token })).book.status, 'RESERVED');
  const picked = (await call(`/loans/${full.loanId}/pickup`, { token: owner.token, method: 'POST', body: { code: issued.code } })).loan;
  assert.equal(picked.status, 'BORROWED'); assert.ok(picked.pickedUpAt); assert.equal(picked.dueStatus, 'UPCOMING'); publicLoan(picked);
  const borrowedCopy = (await call(`/books/${copyId}`, { token: reader.token })).book;
  assert.equal(borrowedCopy.status, 'BORROWED'); assert.equal(borrowedCopy.activeLoanId, full.loanId);
  const consumed = rawLoan(full.loanId);
  for (const key of ['pickupCodeHash', 'pickupCodeSalt', 'pickupCodeAttempts', 'pickupCodeExpiresAt', 'pickupCodeIssuedAt']) assert.equal(consumed[key], undefined);
  await call(`/loans/${full.loanId}/pickup`, { token: owner.token, method: 'POST', body: { code: issued.code }, expected: 409 });
  await loanAction(full.loanId, 'cancel', reader.token, 409);
  await loanAction(full.loanId, 'return', reader.token, 403);
  record('Correct pickup atomically borrows the matching copy, consumes the code, and blocks cancellation/reuse');
  const returned = (await loanAction(full.loanId, 'return', owner.token)).loan;
  assert.equal(returned.status, 'RETURNED'); assert.ok(returned.returnedAt); assert.equal(returned.dueStatus, 'RETURNED'); assert.equal(returned.daysUntilDue, null);
  const availableAfterReturn = (await call(`/books/${copyId}`, { token: owner.token })).book;
  assert.equal(availableAfterReturn.status, 'AVAILABLE'); assert.equal(availableAfterReturn.activeLoanId, undefined);
  record('Owner-confirmed return atomically frees the copy and ends due-date tracking');
  const later = await requestFor(third.token);
  await loanAction(later.loanId, 'approve', owner.token);
  await loanAction(full.loanId, 'return', owner.token);
  assert.equal((await call(`/books/${copyId}`, { token: owner.token })).book.activeLoanId, later.loanId);
  await loanAction(later.loanId, 'cancel', owner.token);
  record('Replaying an old return cannot release a newer reservation');

  const expiring = await requestFor(reader.token, { pickupDate: today, dueDate: today });
  await loanAction(expiring.loanId, 'approve', owner.token);
  const oldCode = await loanAction(expiring.loanId, 'pickup-code', reader.token);
  patchFixture(expiring.loanId, { pickupCodeExpiresAt: new Date(Date.now() - 1000).toISOString(), pickupCodeIssuedAt: new Date(Date.now() - 60000).toISOString() });
  await call(`/loans/${expiring.loanId}/pickup`, { token: owner.token, method: 'POST', body: { code: oldCode.code }, expected: 410 });
  const newCode = await loanAction(expiring.loanId, 'pickup-code', reader.token);
  assert.notEqual(oldCode.code, newCode.code);
  await call(`/loans/${expiring.loanId}/pickup`, { token: owner.token, method: 'POST', body: { code: oldCode.code }, expected: 400 });
  const dueToday = (await call(`/loans/${expiring.loanId}/pickup`, { token: owner.token, method: 'POST', body: { code: newCode.code } })).loan;
  assert.equal(dueToday.dueStatus, 'DUE_TODAY'); assert.equal(dueToday.daysUntilDue, 0);
  record('Expired and superseded pickup codes are rejected; same-day loans show due today');
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  patchFixture(expiring.loanId, { dueDate: yesterday });
  const overdue = (await call(`/loans/${expiring.loanId}`, { token: reader.token })).loan;
  assert.equal(overdue.dueStatus, 'OVERDUE'); assert.equal(overdue.daysUntilDue, -1);
  await loanAction(expiring.loanId, 'return', owner.token);
  assert.equal((await call(`/loans/${expiring.loanId}`, { token: reader.token })).loan.dueStatus, 'RETURNED');
  record('A simulated overdue fixture reports days late and stops being overdue after return');

  const locked = await requestFor(reader.token, { pickupDate: today, dueDate });
  await loanAction(locked.loanId, 'approve', owner.token);
  const lockedCode = await loanAction(locked.loanId, 'pickup-code', reader.token);
  const badGuess = String((Number(lockedCode.code) + 1) % 1000000).padStart(6, '0');
  const guesses = await Promise.all(Array.from({ length: 6 }, async () => {
    const response = await fetchNetwork(`${stack.ApiUrl}/loans/${locked.loanId}/pickup`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` }, body: JSON.stringify({ code: badGuess }), signal: AbortSignal.timeout(30000) });
    await response.text(); assert.ok([400, 409, 429].includes(response.status)); return response.status;
  }));
  assert.equal(guesses.length, 6); assert.equal(Number(rawLoan(locked.loanId).pickupCodeAttempts.N), 5);
  await call(`/loans/${locked.loanId}/pickup`, { token: owner.token, method: 'POST', body: { code: lockedCode.code }, expected: 429 });
  patchFixture(locked.loanId, { pickupCodeIssuedAt: new Date(Date.now() - 60000).toISOString() });
  const recovered = await loanAction(locked.loanId, 'pickup-code', reader.token);
  await call(`/loans/${locked.loanId}/pickup`, { token: owner.token, method: 'POST', body: { code: recovered.code } });
  await loanAction(locked.loanId, 'return', owner.token);
  record('Concurrent wrong guesses stop at five; borrower regeneration restores the pickup flow');
  const handoverRace = await requestFor(reader.token, { pickupDate: today, dueDate });
  await loanAction(handoverRace.loanId, 'approve', owner.token);
  const raceCode = await loanAction(handoverRace.loanId, 'pickup-code', reader.token);
  const competingHandover = await Promise.all([
    ['pickup', owner.token, { code: raceCode.code }], ['cancel', reader.token, {}],
  ].map(async ([action, token, body]) => {
    const response = await fetchNetwork(`${stack.ApiUrl}/loans/${handoverRace.loanId}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    await response.text(); return response.status;
  }));
  assert.deepEqual(competingHandover.sort(), [200, 409]);
  const afterHandoverRace = (await call(`/loans/${handoverRace.loanId}`, { token: owner.token })).loan;
  const copyAfterHandoverRace = (await call(`/books/${copyId}`, { token: owner.token })).book;
  if (afterHandoverRace.status === 'BORROWED') {
    assert.equal(copyAfterHandoverRace.status, 'BORROWED'); assert.equal(copyAfterHandoverRace.activeLoanId, handoverRace.loanId);
    await loanAction(handoverRace.loanId, 'return', owner.token);
  } else { assert.equal(afterHandoverRace.status, 'CANCELLED'); assert.equal(copyAfterHandoverRace.status, 'AVAILABLE'); assert.equal(copyAfterHandoverRace.activeLoanId, undefined); }
  record('Pickup racing cancellation has exactly one winner and consistent loan/copy states');
} finally {
  const cleanupErrors = [];
  const cleanup = (label, action) => { try { action(); } catch { cleanupErrors.push(label); } };
  if (locationWishId) cleanup('test location wish', () => aws(['dynamodb','delete-item','--table-name',wishesTable,'--key',JSON.stringify({wishId:{S:locationWishId}})]));
  for (const notificationId of matchIds) cleanup('test location match', () => aws(['dynamodb','delete-item','--table-name',matchesTable,'--key',JSON.stringify({notificationId:{S:notificationId}})]));
  for (const loanId of loanIds) cleanup('test loan', () => aws(['dynamodb', 'delete-item', '--table-name', loansTable, '--key', JSON.stringify({ loanId: { S: loanId } })]));
  try { await cleanupLoanAlerts(stack, loanIds); } catch { cleanupErrors.push('test alerts and schedules'); }
  if (listingCreated) cleanup('test listing', () => aws(['dynamodb', 'delete-item', '--table-name', booksTable, '--key', JSON.stringify({ copyId: { S: copyId } })]));
  if (photoKey) cleanup('test photo', () => aws(['s3api', 'delete-object', '--bucket', stack.PhotosBucket, '--key', photoKey]));
  for (const user of testUsers) {
    if (user.userId) cleanup('test profile', () => aws(['dynamodb', 'delete-item', '--table-name', usersTable, '--key', JSON.stringify({ userId: { S: user.userId } })]));
    cleanup('test identity', () => aws(['cognito-idp', 'admin-delete-user', '--user-pool-id', stack.UserPoolId, '--username', user.username]));
  }
  await signOut();
  const report = { checkedAt: new Date().toISOString(), apiUrl: stack.ApiUrl, region, passed, cleanupComplete: cleanupErrors.length === 0, cleanupErrors, emailSignupVerified: false, note: 'Temporary admin-created identities test SRP, API, persistence, uploads and privacy. Real email signup requires the browser verification flow.' };
  await mkdir(new URL('../artifacts/', import.meta.url), { recursive: true });
  await writeFile(new URL('../artifacts/cloud-verification.json', import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
  if (cleanupErrors.length) throw new Error(`Cleanup needs attention: ${cleanupErrors.join(', ')}`);
  console.log('Temporary test accounts, profiles, loans, listing, and photo removed.');
}
