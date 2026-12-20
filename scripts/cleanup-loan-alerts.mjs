import { execFileSync } from 'node:child_process';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { SchedulerClient, DeleteScheduleCommand } from '@aws-sdk/client-scheduler';
// Administrative verification cleanup, restricted to explicitly supplied fixture IDs.
export async function cleanupLoanAlerts(stack, loanIds) {
  loanIds = [...loanIds];
  if (!loanIds.length) return;
  const aws = args => JSON.parse(execFileSync('aws', [...args, '--region', stack.Region, '--output', 'json', '--no-cli-pager', '--cli-connect-timeout', '10', '--cli-read-timeout', '30'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim() || '{}');
  const resources = aws(['cloudformation', 'list-stack-resources', '--stack-name', 'WinterShelf']).StackResourceSummaries;
  const table = resources.find(row => row.ResourceType === 'AWS::DynamoDB::Table' && row.LogicalResourceId.startsWith('Alerts'))?.PhysicalResourceId;
  const db = DynamoDBDocumentClient.from(new DynamoDBClient({ region: stack.Region, maxAttempts: 8 }));
  if (table) {
    let cursor;
    do {
      const page = await db.send(new ScanCommand({ TableName: table, ExclusiveStartKey: cursor, ConsistentRead: true }));
      const fixtures = (page.Items ?? []).filter(item => loanIds.includes(item.loanId));
      for (let i = 0; i < fixtures.length; i += 5) await Promise.all(fixtures.slice(i, i + 5).map(item => db.send(new DeleteCommand({ TableName: table, Key: { notificationId: item.notificationId } }))));
      cursor = page.LastEvaluatedKey;
    } while (cursor);
  }
  const scheduler = new SchedulerClient({ region: stack.Region, maxAttempts: 8 });
  if (stack.ReminderScheduleGroup) for (const id of loanIds) await Promise.all(['pickup_reminder', 'due_soon', 'due_today', 'overdue'].map(async kind => {
    try { await scheduler.send(new DeleteScheduleCommand({ GroupName: stack.ReminderScheduleGroup, Name: `ws-${id}-${kind}` })); }
    catch (error) { if (error.name !== 'ResourceNotFoundException') throw error; }
  }));
}
