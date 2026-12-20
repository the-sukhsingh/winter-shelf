// Removes only the explicitly labelled fixture created by the browser smoke test.
// Supply the test owner's email to scope cleanup to their Cognito subject.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

const email = process.argv[2];
assert.ok(email?.includes('@'), 'Supply the browser test account email.');
const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
function aws(args) {
  try {
    const result = execFileSync('aws', [...args, '--region', stack.Region, '--output', 'json', '--no-cli-pager'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    return result.trim() ? JSON.parse(result) : {};
  } catch { throw new Error(`AWS operation failed: ${args[0]} ${args[1]}`); }
}
const user = aws(['cognito-idp', 'admin-get-user', '--user-pool-id', stack.UserPoolId, '--username', email]);
assert.equal(user.UserStatus, 'CONFIRMED');
assert.equal(user.UserAttributes.find(a => a.Name === 'email_verified')?.Value, 'true');
const ownerId = user.UserAttributes.find(a => a.Name === 'sub')?.Value;
assert.ok(ownerId);
const resources = aws(['cloudformation', 'list-stack-resources', '--stack-name', 'WinterShelf']).StackResourceSummaries;
const table = resources.find(r => r.ResourceType === 'AWS::DynamoDB::Table' && r.LogicalResourceId.startsWith('BookCopies'))?.PhysicalResourceId;
assert.ok(table);
const title = 'Winter Shelf — browser upload test';
const author = 'Winter Shelf verification';
const condition = 'Test listing created to verify the live browser and AWS photo-upload flow. Not a real book offered for borrowing.';
const values = { ':title': { S: title }, ':author': { S: author }, ':owner': { S: ownerId } };
const scanArgs = ['dynamodb', 'scan', '--table-name', table, '--consistent-read', '--filter-expression', 'title = :title AND author = :author AND ownerId = :owner', '--expression-attribute-values', JSON.stringify(values)];
const records = aws(scanArgs);
assert.ok(!records.LastEvaluatedKey, 'Refusing cleanup of a paginated result; review fixtures manually.');
assert.equal(records.Items.length, 1, 'Expected exactly one matching browser-test fixture.');
const item = records.Items[0];
assert.equal(item.condition?.S, condition);
assert.equal(item.ownerId?.S, ownerId);
assert.equal(item.status?.S, 'AVAILABLE');
assert.ok(Date.now() - Date.parse(item.createdAt.S) < 86400000, 'Refusing cleanup of a fixture more than a day old.');
assert.match(item.copyId.S, /^[a-f0-9-]{36}$/);
assert.ok(item.photoKey?.S.startsWith(`users/${ownerId}/`), 'Expected a fixture photo owned by this test account.');
aws(['dynamodb', 'delete-item', '--table-name', table, '--key', JSON.stringify({ copyId: item.copyId }), '--condition-expression', 'title = :title AND author = :author AND ownerId = :owner AND #condition = :condition AND createdAt = :created', '--expression-attribute-names', JSON.stringify({ '#condition': 'condition' }), '--expression-attribute-values', JSON.stringify({ ...values, ':condition': { S: condition }, ':created': item.createdAt })]);
aws(['s3api', 'delete-object', '--bucket', stack.PhotosBucket, '--key', item.photoKey.S]);
const after = aws(['dynamodb', 'get-item', '--table-name', table, '--key', JSON.stringify({ copyId: item.copyId }), '--consistent-read']);
assert.equal(after.Item, undefined);
await writeFile(new URL('../artifacts/browser-test-cleanup.json', import.meta.url), `${JSON.stringify({ cleanedAt: new Date().toISOString(), copyId: item.copyId.S, listingRemoved: true, photoRemoved: true, accountPreserved: true, profilePreserved: true, cognitoAccountConfirmed: true, emailVerified: true }, null, 2)}\n`);
console.log('Browser test listing and photo removed. Account and profile preserved.');
