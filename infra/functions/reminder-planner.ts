import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { SchedulerClient, CreateScheduleCommand, UpdateScheduleCommand, DeleteScheduleCommand } from '@aws-sdk/client-scheduler';
import type { DynamoDBStreamHandler } from 'aws-lambda';
import { reminderKinds, reminderSchedules, type ReminderKind } from '../../shared/notification-rules.js';
import type { Loan } from '../../shared/loan-rules.js';
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const scheduler = new SchedulerClient({});
export const scheduleName = (loanId: string, kind: ReminderKind) => `ws-${loanId}-${kind.toLowerCase()}`;
export const handler: DynamoDBStreamHandler = async event => {
  const failures: { itemIdentifier: string }[] = [];
  for (const record of event.Records) {
    try {
      const old = record.dynamodb?.OldImage, next = record.dynamodb?.NewImage;
      if (record.eventName === 'MODIFY' && ['status', 'pickupPlanVersion', 'dueDate'].every(key => JSON.stringify(old?.[key]) === JSON.stringify(next?.[key]))) continue;
      const loanId = record.dynamodb?.Keys?.loanId?.S; if (!loanId) continue;
      const loan = (await db.send(new GetCommand({ TableName: process.env.LOANS_TABLE!, Key: { loanId }, ConsistentRead: true }))).Item as Loan | undefined;
      const planned = loan && loan.campusId === process.env.CAMPUS_ID ? reminderSchedules(loan) : [];
      for (const kind of reminderKinds) {
        const name = scheduleName(loanId, kind); const plan = planned.find(item => item.input.kind === kind);
        if (!plan) { try { await scheduler.send(new DeleteScheduleCommand({ Name: name, GroupName: process.env.SCHEDULE_GROUP! })); } catch (error) { if ((error as Error).name !== 'ResourceNotFoundException') throw error; } continue; }
        const config = { Name: name, GroupName: process.env.SCHEDULE_GROUP!, ScheduleExpression: `at(${plan.at.slice(0, 19)})`, ScheduleExpressionTimezone: 'UTC', FlexibleTimeWindow: { Mode: 'OFF' as const }, ActionAfterCompletion: 'DELETE' as const,
          Target: { Arn: process.env.REMINDER_ARN!, RoleArn: process.env.SCHEDULER_ROLE_ARN!, Input: JSON.stringify(plan.input), RetryPolicy: { MaximumEventAgeInSeconds: 3600, MaximumRetryAttempts: 3 }, DeadLetterConfig: { Arn: process.env.FAILURES_ARN! } } };
        try { await scheduler.send(new CreateScheduleCommand(config)); } catch (error) { if ((error as Error).name !== 'ConflictException') throw error; await scheduler.send(new UpdateScheduleCommand(config)); }
      }
    } catch (error) { console.error('Reminder planning failed', { eventId: record.eventID, errorName: (error as Error).name }); failures.push({ itemIdentifier: record.dynamodb!.SequenceNumber! }); }
  }
  return { batchItemFailures: failures };
};
