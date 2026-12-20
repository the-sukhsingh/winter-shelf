// Isolated records for testing Day 2 through an already signed-in browser.
// Synthetic peer IDs are fixtures, not login accounts. No credentials are saved.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const [mode, email] = process.argv.slice(2);
assert.ok(['setup', 'cleanup'].includes(mode), 'Use setup <test-owner-email> or cleanup.');
const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
const statePath = new URL('../artifacts/day2-browser-fixtures.json', import.meta.url);
const aws = args => {
  try {
    const result = execFileSync('aws', [...args, '--region', stack.Region, '--output', 'json', '--no-cli-pager'], { encoding: 'utf8', env: { ...process.env, AWS_CLI_OUTPUT_ENCODING: 'UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    return result.trim() ? JSON.parse(result) : {};
  } catch { throw new Error(`Fixture operation failed: ${args[0]} ${args[1]}`); }
};
const resources = aws(['cloudformation', 'list-stack-resources', '--stack-name', 'WinterShelf']).StackResourceSummaries;
const table = prefix => resources.find(r => r.ResourceType === 'AWS::DynamoDB::Table' && r.LogicalResourceId.startsWith(prefix))?.PhysicalResourceId;
const books = table('BookCopies'); const loans = table('Loans'); const users = table('Users');
assert.ok(books && loans && users, 'Deploy Day 2 first.');
const typed = item => Object.fromEntries(Object.entries(item).map(([key, value]) => [key, { S: value }]));
const put = (tableName, item, key) => aws(['dynamodb', 'put-item', '--table-name', tableName, '--item', JSON.stringify(typed(item)), '--condition-expression', `attribute_not_exists(${key})`]);
if (mode === 'setup') {
  assert.ok(email?.includes('@'), 'Supply the signed-in test owner email.');
  try {
    const old = JSON.parse(await readFile(statePath, 'utf8'));
    assert.ok(old.cleanedAt, 'Clean up the previous browser fixtures first.');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const identity = aws(['cognito-idp', 'admin-get-user', '--user-pool-id', stack.UserPoolId, '--username', email]);
  const userId = identity.UserAttributes.find(a => a.Name === 'sub')?.Value;
  assert.ok(userId);
  const profile = aws(['dynamodb', 'get-item', '--table-name', users, '--key', JSON.stringify({ userId: { S: userId } }), '--consistent-read']).Item;
  assert.ok(profile?.displayName?.S, 'The test owner must have a campus profile.');
  const campusId = profile.campusId.S;
  const createdAt = new Date().toISOString();
  const pickupDate = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const dueDate = new Date(Date.now() + 8 * 86400000).toISOString().slice(0, 10);
  const availableUntil = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const peer = randomUUID();
  const borrowCopyId = randomUUID(); const ownerCopyId = randomUUID();
  const state = { createdAt, books: [borrowCopyId, ownerCopyId], loans: [randomUUID(), randomUUID()], pickupDate, dueDate, cleanedAt: null };
  // Persist IDs first so cleanup can recover from a partially completed setup.
  await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`);
  const base = { campusId, category: 'Other', condition: 'DAY2_BROWSER_FIXTURE: temporary test copy, not a real borrowing offer.', author: 'Winter Shelf verification', pickupLocation: 'Campus library — test fixture', availableFrom: createdAt.slice(0, 10), availableUntil, createdAt, status: 'AVAILABLE' };
  put(books, { ...base, copyId: borrowCopyId, title: 'Day 2 — browser borrowing test', ownerId: peer, ownerName: 'Test book owner' }, 'copyId');
  put(books, { ...base, copyId: ownerCopyId, title: 'Day 2 — browser owner test', ownerId: userId, ownerName: profile.displayName.S }, 'copyId');
  for (const [index, loanId] of state.loans.entries()) put(loans, { loanId, copyId: ownerCopyId, campusId, ownerId: userId, borrowerId: randomUUID(), ownerName: profile.displayName.S, borrowerName: `Test borrower ${index + 1}`, titleSnapshot: 'Day 2 — browser owner test', pickupLocation: base.pickupLocation, pickupDate, dueDate, createdAt, status: 'REQUESTED' }, 'loanId');
  console.log('Seeded two labelled Day 2 copies and two incoming requests for browser verification.');
} else {
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  assert.ok(state.books?.length === 2 && state.books.every(id => /^[a-f0-9-]{36}$/.test(id)));
  assert.ok(Date.now() - Date.parse(state.createdAt) < 86400000, 'Review older fixtures manually.');
  for (const copyId of state.books) {
    // Scan with a copy-specific filter so even a newly created request missing
    // from its GSI is found. The CLI paginates; no other campus data is returned.
    const matching = aws(['dynamodb', 'scan', '--table-name', loans, '--consistent-read', '--filter-expression', 'copyId = :copy', '--expression-attribute-values', JSON.stringify({ ':copy': { S: copyId } })]).Items;
    for (const loan of matching) {
      assert.ok(loan.titleSnapshot.S.startsWith('Day 2 — browser '));
      assert.ok(['REQUESTED', 'APPROVED', 'DECLINED', 'CANCELLED'].includes(loan.status.S));
      aws(['dynamodb', 'delete-item', '--table-name', loans, '--key', JSON.stringify({ loanId: loan.loanId }), '--condition-expression', 'copyId = :copy', '--expression-attribute-values', JSON.stringify({ ':copy': { S: copyId } })]);
    }
    const item = aws(['dynamodb', 'get-item', '--table-name', books, '--key', JSON.stringify({ copyId: { S: copyId } }), '--consistent-read']).Item;
    if (item) {
      assert.equal(item.condition?.S, 'DAY2_BROWSER_FIXTURE: temporary test copy, not a real borrowing offer.');
      aws(['dynamodb', 'delete-item', '--table-name', books, '--key', JSON.stringify({ copyId: { S: copyId } }), '--condition-expression', '#condition = :fixture', '--expression-attribute-names', JSON.stringify({ '#condition': 'condition' }), '--expression-attribute-values', JSON.stringify({ ':fixture': item.condition })]);
    }
  }
  state.cleanedAt = new Date().toISOString();
  await writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`);
  console.log('Removed only the two Day 2 fixture copies and their loans. Existing accounts and profiles preserved.');
}
