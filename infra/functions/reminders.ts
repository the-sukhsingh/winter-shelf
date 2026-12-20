import { notificationAwareClient } from './notification-preferences.js';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import { z } from 'zod';
import { reminderKinds, reminderRelevant, reminderThreshold } from '../../shared/notification-rules.js';
import type { Loan } from '../../shared/loan-rules.js';
import { alertRecord } from './alerts.js';
const db = notificationAwareClient(DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } }), {users:process.env.USERS_TABLE!,campusId:process.env.CAMPUS_ID!,alerts:process.env.ALERTS_TABLE,matches:process.env.NOTIFICATIONS_TABLE});
export const reminderSchema = z.object({ loanId: z.uuid(), kind: z.enum(reminderKinds), expectedDueDate: z.iso.date(), expectedPlanVersion: z.number().int().min(0) }).strict();
export async function deliverReminder(input: z.infer<typeof reminderSchema>, client: DynamoDBDocumentClient, config: { loans: string; alerts: string; campusId: string }, now = new Date()) {
  const loan = (await client.send(new GetCommand({ TableName: config.loans, Key: { loanId: input.loanId }, ConsistentRead: true }))).Item as Loan | undefined;
  if (!loan || loan.campusId !== config.campusId || loan.dueDate !== input.expectedDueDate || (input.kind === 'PICKUP_REMINDER' && (loan.pickupPlanVersion ?? 0) !== input.expectedPlanVersion) || !reminderRelevant(loan, input.kind, now) || now.getTime() < reminderThreshold(loan, input.kind)) return { delivered: false };
  const pickup = input.kind === 'PICKUP_REMINDER';
  const recipients = pickup || input.kind === 'OVERDUE' ? [loan.borrowerId, loan.ownerId] : [loan.borrowerId];
  const key = pickup ? String(input.expectedPlanVersion) : input.expectedDueDate;
  try {
    const result = await client.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: config.loans, Key: { loanId: loan.loanId }, ConditionExpression: `#status = :status AND dueDate = :due AND campusId = :campus${pickup ? ' AND pickupPlanVersion = :version AND pickupPlan.#state = :confirmed AND pickupPlan.#at > :now' : ''}`, ExpressionAttributeNames: { '#status': 'status', ...(pickup ? { '#state': 'state', '#at': 'at' } : {}) }, ExpressionAttributeValues: { ':status': pickup ? 'APPROVED' : 'BORROWED', ':due': input.expectedDueDate, ':campus': config.campusId, ...(pickup ? { ':version': input.expectedPlanVersion, ':confirmed': 'CONFIRMED', ':now': now.toISOString() } : {}) } } },
      ...recipients.map(userId => ({ Put: { TableName: config.alerts, Item: alertRecord(loan, input.kind, userId, key, now.toISOString()), ConditionExpression: 'attribute_not_exists(notificationId)' } })),
    ] }));
    return { delivered: !(result as {preferencesSuppressed?:boolean}).preferencesSuppressed };
  } catch (error) {
    const e = error as { name?: string; CancellationReasons?: { Code?: string }[] };
    if (e.name === 'TransactionCanceledException' && e.CancellationReasons?.some(reason => reason.Code === 'ConditionalCheckFailed')) return { delivered: false };
    throw error;
  }
}
export const handler = (event: unknown) => deliverReminder(reminderSchema.parse(event), db, { loans: process.env.LOANS_TABLE!, alerts: process.env.ALERTS_TABLE!, campusId: process.env.CAMPUS_ID! });
