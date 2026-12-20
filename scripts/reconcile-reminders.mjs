import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
const aws = args => JSON.parse(execFileSync('aws', [...args, '--region', stack.Region, '--output', 'json', '--no-cli-pager', '--cli-connect-timeout', '10', '--cli-read-timeout', '30'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim() || '{}');
const resources = aws(['cloudformation', 'list-stack-resources', '--stack-name', 'WinterShelf']).StackResourceSummaries;
const table = resources.find(row => row.ResourceType === 'AWS::DynamoDB::Table' && row.LogicalResourceId.startsWith('Loans')).PhysicalResourceId;
const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: stack.Region }));
let cursor; const loans = [];
do { const page = await db.send(new ScanCommand({ TableName: table, FilterExpression: '#s IN (:approved, :borrowed)', ExpressionAttributeNames: { '#s': 'status' }, ExpressionAttributeValues: { ':approved': 'APPROVED', ':borrowed': 'BORROWED' }, ProjectionExpression: 'loanId', ExclusiveStartKey: cursor })); loans.push(...page.Items); cursor = page.LastEvaluatedKey; } while (cursor);
console.log(`${loans.length} active loans ${process.argv.includes('--apply') ? 'to reconcile' : '(preview; use --apply to schedule)'}.`);
if (process.argv.includes('--apply')) for (let index = 0; index < loans.length; index += 10) {
  const payload = new URL('../artifacts/reminder-reconciliation-input.json', import.meta.url), output = new URL('../artifacts/reminder-reconciliation-output.json', import.meta.url);
  await writeFile(payload, JSON.stringify({ Records: loans.slice(index, index + 10).map((loan, n) => ({ eventName: 'INSERT', eventID: `reconcile-${n}`, dynamodb: { Keys: { loanId: { S: loan.loanId } }, SequenceNumber: `${n}` } })) }));
  const result = aws(['lambda', 'invoke', '--function-name', stack.ReminderPlannerArn, '--payload', `fileb://${fileURLToPath(payload)}`, fileURLToPath(output)]);
  const body = JSON.parse(await readFile(output, 'utf8')); if (result.FunctionError || body.batchItemFailures?.length) throw new Error('Reminder reconciliation failed; inspect planner logs.');
}
