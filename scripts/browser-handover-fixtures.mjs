// A real temporary Cognito peer drives the counterpart actions while the
// browser stays signed in as the user. Passwords and tokens are never saved.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';

const [mode, argument] = process.argv.slice(2);
assert.ok(['setup', 'approve-borrower', 'pickup-code', 'confirm-borrower', 'return-borrower', 'overdue', 'cleanup'].includes(mode), 'Unknown fixture command.');
const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
const path = new URL('../artifacts/day3-browser-fixtures.json', import.meta.url);
const aws = args => {
  try {
    const output = execFileSync('aws', [...args, '--region', stack.Region, '--output', 'json', '--no-cli-pager'], { encoding: 'utf8', env: { ...process.env, AWS_CLI_OUTPUT_ENCODING: 'UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    return output.trim() ? JSON.parse(output) : {};
  } catch { throw new Error(`Fixture operation failed: ${args[0]} ${args[1]}`); }
};
const resources = aws(['cloudformation', 'list-stack-resources', '--stack-name', 'WinterShelf']).StackResourceSummaries;
const table = prefix => resources.find(r => r.ResourceType === 'AWS::DynamoDB::Table' && r.LogicalResourceId.startsWith(prefix))?.PhysicalResourceId;
const books = table('BookCopies'); const loans = table('Loans'); const users = table('Users');
assert.ok(books && loans && users);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const typed = item => Object.fromEntries(Object.entries(item).map(([key, value]) => [key, { S: value }]));
const persist = state => writeFile(path, `${JSON.stringify(state, null, 2)}\n`);
const scanLoans = copyId => aws(['dynamodb', 'scan', '--table-name', loans, '--consistent-read', '--filter-expression', 'copyId = :copy', '--expression-attribute-values', JSON.stringify({ ':copy': { S: copyId } })]).Items;
Amplify.configure({ Auth: { Cognito: { userPoolId: stack.UserPoolId, userPoolClientId: stack.UserPoolClientId } } });
async function peerToken(state) {
  assert.match(state.peerUsername, /^winter-shelf-handover-[a-f0-9-]+@example\.invalid$/);
  const password = `Ws1!${randomBytes(24).toString('base64url')}`;
  aws(['cognito-idp', 'admin-set-user-password', '--user-pool-id', stack.UserPoolId, '--username', state.peerUsername, '--password', password, '--permanent']);
  const result = await signIn({ username: state.peerUsername, password }); assert.ok(result.isSignedIn);
  const session = await fetchAuthSession();
  return { token: session.tokens.accessToken.toString(), userId: String(session.tokens.accessToken.payload.sub) };
}
async function call(route, token, body, method = 'POST') {
  const result = await fetch(`${stack.ApiUrl}${route}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}), signal: AbortSignal.timeout(30000) });
  const data = await result.json(); assert.ok(result.ok, `${route}: ${result.status} ${data.message ?? ''}`); return data;
}
if (mode === 'setup') {
  assert.ok(argument?.includes('@'), 'Supply the signed-in browser account email.');
  try { assert.ok(JSON.parse(await readFile(path, 'utf8')).cleanedAt, 'Clean up previous handover fixtures first.'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const real = aws(['cognito-idp', 'admin-get-user', '--user-pool-id', stack.UserPoolId, '--username', argument]);
  const userId = real.UserAttributes.find(a => a.Name === 'sub')?.Value; assert.ok(userId);
  const profile = aws(['dynamodb', 'get-item', '--table-name', users, '--key', JSON.stringify({ userId: { S: userId } }), '--consistent-read']).Item;
  assert.ok(profile?.displayName?.S);
  const state = { createdAt: new Date().toISOString(), peerUsername: `winter-shelf-handover-${randomUUID()}@example.invalid`, peerId: null, realUserId: userId, borrowerCopyId: randomUUID(), ownerCopyId: randomUUID(), ownerLoanId: randomUUID(), borrowerLoanId: null, cleanedAt: null };
  await persist(state);
  aws(['cognito-idp', 'admin-create-user', '--user-pool-id', stack.UserPoolId, '--username', state.peerUsername, '--message-action', 'SUPPRESS', '--user-attributes', JSON.stringify([{ Name: 'email', Value: state.peerUsername }, { Name: 'email_verified', Value: 'true' }])]);
  const peer = await peerToken(state); state.peerId = peer.userId; await persist(state);
  await call('/me', peer.token, { location: {state:'Maharashtra',city:'Mumbai',area:'Andheri'}, displayName: 'Handover test reader' }, 'PUT');
  const until = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const dueDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const input = { author: 'Winter Shelf verification', category: 'Other', condition: 'DAY3_BROWSER_FIXTURE: temporary test copy, not a real borrowing offer.', pickupLocation: 'Campus library — test fixture', availableFrom: today, availableUntil: until };
  await call('/books', peer.token, { ...input, copyId: state.borrowerCopyId, title: 'Day 3 — borrower handover test' });
  // The user's copy is a labelled listing fixture. Its peer request and all
  // subsequent approvals, codes, pickups and returns use the normal API.
  const ownerCopy = { ...input, copyId: state.ownerCopyId, title: 'Day 3 — owner handover test', ownerId: userId, ownerName: profile.displayName.S, campusId: profile.campusId.S, createdAt: state.createdAt, status: 'AVAILABLE' };
  aws(['dynamodb', 'put-item', '--table-name', books, '--item', JSON.stringify(typed(ownerCopy)), '--condition-expression', 'attribute_not_exists(copyId)']);
  await call('/loans', peer.token, { loanId: state.ownerLoanId, copyId: state.ownerCopyId, pickupDate: today, dueDate });
  await signOut(); console.log('Created two labelled Day 3 copies and one real peer borrowing request.');
} else {
  const state = JSON.parse(await readFile(path, 'utf8'));
  assert.ok(!state.cleanedAt, 'These fixtures have already been cleaned.');
  assert.ok(Date.now() - Date.parse(state.createdAt) < 86400000, 'Review older fixtures manually.');
  assert.notEqual(state.realUserId, state.peerId);
  if (mode === 'cleanup') {
    for (const copyId of [state.borrowerCopyId, state.ownerCopyId]) {
      assert.match(copyId, /^[a-f0-9-]{36}$/);
      for (const loan of scanLoans(copyId)) {
        assert.ok(loan.titleSnapshot.S.startsWith('Day 3 — '));
        aws(['dynamodb', 'delete-item', '--table-name', loans, '--key', JSON.stringify({ loanId: loan.loanId }), '--condition-expression', 'copyId = :copy', '--expression-attribute-values', JSON.stringify({ ':copy': { S: copyId } })]);
      }
      const item = aws(['dynamodb', 'get-item', '--table-name', books, '--key', JSON.stringify({ copyId: { S: copyId } }), '--consistent-read']).Item;
      if (item) {
        assert.equal(item.condition.S, 'DAY3_BROWSER_FIXTURE: temporary test copy, not a real borrowing offer.');
        aws(['dynamodb', 'delete-item', '--table-name', books, '--key', JSON.stringify({ copyId: { S: copyId } }), '--condition-expression', '#condition = :fixture', '--expression-attribute-names', JSON.stringify({ '#condition': 'condition' }), '--expression-attribute-values', JSON.stringify({ ':fixture': item.condition })]);
      }
    }
    if (state.peerId) aws(['dynamodb', 'delete-item', '--table-name', users, '--key', JSON.stringify({ userId: { S: state.peerId } })]);
    assert.match(state.peerUsername, /^winter-shelf-handover-[a-f0-9-]+@example\.invalid$/);
    aws(['cognito-idp', 'admin-delete-user', '--user-pool-id', stack.UserPoolId, '--username', state.peerUsername]);
    state.cleanedAt = new Date().toISOString(); await persist(state);
    console.log('Removed Day 3 fixture copies, loans, peer profile and peer account. User account/profile preserved.');
  } else if (mode === 'overdue') {
    const id = state.borrowerLoanId; assert.ok(id);
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    aws(['dynamodb', 'update-item', '--table-name', loans, '--key', JSON.stringify({ loanId: { S: id } }), '--update-expression', 'SET dueDate = :due', '--condition-expression', 'copyId = :copy AND #status = :borrowed', '--expression-attribute-names', JSON.stringify({ '#status': 'status' }), '--expression-attribute-values', JSON.stringify({ ':due': { S: yesterday }, ':copy': { S: state.borrowerCopyId }, ':borrowed': { S: 'BORROWED' } })]);
    console.log('Moved only the borrowed test fixture due date to yesterday to verify overdue display.');
  } else {
    const peer = await peerToken(state); assert.equal(peer.userId, state.peerId);
    if (mode === 'approve-borrower') {
      const matching = scanLoans(state.borrowerCopyId).filter(l => l.borrowerId.S === state.realUserId && l.status.S === 'REQUESTED'); assert.equal(matching.length, 1);
      state.borrowerLoanId = matching[0].loanId.S; await persist(state);
      await call(`/loans/${state.borrowerLoanId}/approve`, peer.token);
      console.log('The authenticated peer owner approved the browser user’s request.');
    } else if (mode === 'pickup-code') {
      const issued = await call(`/loans/${state.ownerLoanId}/pickup-code`, peer.token);
      // This handover code is intentionally shown for entry into the owner UI;
      // it is not an account credential and is not saved in an artifact.
      console.log(`Owner test pickup code: ${issued.code}`);
    } else if (mode === 'confirm-borrower') {
      assert.match(argument ?? '', /^\d{6}$/);
      await call(`/loans/${state.borrowerLoanId}/pickup`, peer.token, { code: argument });
      console.log('The authenticated peer owner confirmed pickup using the borrower’s browser-generated code.');
    } else if (mode === 'return-borrower') {
      await call(`/loans/${state.borrowerLoanId}/return`, peer.token);
      console.log('The authenticated peer owner confirmed return of the borrowed fixture.');
    }
    await signOut();
  }
}
