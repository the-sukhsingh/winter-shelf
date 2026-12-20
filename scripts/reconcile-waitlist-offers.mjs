import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
const aws = args => JSON.parse(execFileSync('aws', [...args, '--region', stack.Region, '--output', 'json', '--no-cli-pager'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim() || '{}');
const resources = aws(['cloudformation', 'list-stack-resources', '--stack-name', 'WinterShelf']).StackResourceSummaries;
const table = prefix => resources.find(row => row.ResourceType === 'AWS::DynamoDB::Table' && row.LogicalResourceId.startsWith(prefix)).PhysicalResourceId;
const campusId = JSON.parse(await readFile(new URL('../infra/cdk.json', import.meta.url), 'utf8')).context?.campusId ?? 'campus-001';
const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: stack.Region }));
const copies = new Set(); let cursor;
do { const page = await db.send(new ScanCommand({ TableName: table('Waitlist'), ProjectionExpression: 'copyId', ExclusiveStartKey: cursor, ConsistentRead: true })); for (const row of page.Items ?? []) copies.add(row.copyId); cursor = page.LastEvaluatedKey; } while (cursor);
let eligible = 0;
for (const copyId of copies) {
  const book = (await db.send(new GetCommand({ TableName: table('BookCopies'), Key: { copyId }, ConsistentRead: true }))).Item;
  if (!book || book.campusId !== campusId || book.status !== 'AVAILABLE' || book.activeLoanId) continue; eligible++;
  if (!process.argv.includes('--apply')) continue;
  if (!book.waitlistOffer) try { await db.send(new UpdateCommand({ TableName: table('BookCopies'), Key: { copyId }, UpdateExpression: 'SET waitlistPending = :pending', ConditionExpression: '#status = :available AND campusId = :campus AND attribute_not_exists(activeLoanId) AND attribute_not_exists(waitlistOffer)', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':campus': campusId, ':pending': true, ':available': 'AVAILABLE' } })); } catch (error) { if (error.name !== 'ConditionalCheckFailedException') throw error; }
  const input = new URL('../artifacts/offer-reconcile-input.json', import.meta.url), output = new URL('../artifacts/offer-reconcile-output.json', import.meta.url);
  await writeFile(input, JSON.stringify({ Records: [{ eventName: 'MODIFY', eventID: 'migration', dynamodb: { Keys: { copyId: { S: copyId } }, SequenceNumber: '1' } }] }));
  const result = aws(['lambda', 'invoke', '--function-name', stack.WaitlistWorkerArn, '--payload', `fileb://${fileURLToPath(input)}`, fileURLToPath(output)]);
  if (result.FunctionError || JSON.parse(await readFile(output, 'utf8')).batchItemFailures?.length) throw new Error('Offer reconciliation failed. Inspect waitlist logs.');
}
console.log(`${eligible} available queued copies ${process.argv.includes('--apply') ? 'reconciled' : 'found (preview; use --apply)'}.`);
