import { z } from 'zod';
import { GetCommand, TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { extensionDateProblem, type ExtensionAction, type LoanExtension } from '../../shared/loan-rules.js';
import { LoanError, presentLoan, type StoredLoan } from './pickup.js';
import { loanNotificationWrites } from './alerts.js';
const version = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1);
export const extensionRequestSchema = z.object({ requestId: z.uuid(), expectedVersion: version, requestedDueDate: z.iso.date(), reason: z.string().trim().max(300).default('') }).strict();
export const extensionDecisionSchema = z.object({ requestId: z.uuid(), expectedVersion: version }).strict();
export async function handleExtension(action: ExtensionAction, loan: StoredLoan, body: unknown, userId: string, db: DynamoDBDocumentClient, config: { loans: string; books: string; campusId: string; alerts?: string }) {
  if (loan.campusId !== config.campusId || ![loan.ownerId, loan.borrowerId].includes(userId)) throw new LoanError(404, 'Request not found.');
  const requesting = action === 'extension-request';
  if (userId !== (requesting ? loan.borrowerId : loan.ownerId)) throw new LoanError(403, requesting ? 'Only the borrower can ask for more time.' : 'Only the owner can approve or decline an extension.');
  const input = requesting ? extensionRequestSchema.parse(body) : extensionDecisionSchema.parse(body);
  const current = loan.extension;
  if (requesting && current?.requestId === input.requestId) {
    const request = extensionRequestSchema.parse(input);
    if (request.requestedDueDate !== current.requestedDueDate || request.reason !== current.reason) throw new LoanError(409, 'This extension identifier is already in use. Start a new request.');
    return { statusCode: 200, data: { loan: presentLoan(loan) } };
  }
  const target = action === 'extension-approve' ? 'APPROVED' : 'DECLINED';
  if (!requesting && current?.requestId === input.requestId && current.state === target) return { statusCode: 200, data: { loan: presentLoan(loan) } };
  if (loan.status !== 'BORROWED') throw new LoanError(409, 'Extensions are available only while a copy is borrowed.');
  if ((loan.extensionVersion ?? 0) !== input.expectedVersion) throw new LoanError(409, 'The extension request changed. Refresh before trying again.');
  if (requesting && current?.state === 'PENDING') throw new LoanError(409, 'An extension request is already awaiting the owner’s decision.');
  if (!requesting && (!current || current.requestId !== input.requestId || current.state !== 'PENDING' || current.fromDueDate !== loan.dueDate)) throw new LoanError(409, 'This extension is no longer awaiting a decision. Refresh your requests.');
  const book = (await db.send(new GetCommand({ TableName: config.books, Key: { copyId: loan.copyId }, ConsistentRead: true }))).Item;
  if (!book || book.campusId !== config.campusId || book.ownerId !== loan.ownerId || book.status !== 'BORROWED' || book.activeLoanId !== loan.loanId) throw new LoanError(409, 'The borrowed copy changed. Refresh before trying again.');
  const stamp = new Date().toISOString(); const nextVersion = input.expectedVersion + 1;
  let extension: LoanExtension;
  if (requesting) { const request = extensionRequestSchema.parse(input); extension = { requestId: request.requestId, fromDueDate: loan.dueDate, requestedDueDate: request.requestedDueDate, reason: request.reason, state: 'PENDING', requestedAt: stamp }; }
  else extension = { ...current!, state: target, decidedAt: stamp, decidedBy: userId };
  const approving = action === 'extension-approve';
  if (requesting || approving) {
    const problem = extensionDateProblem(extension.requestedDueDate, loan.dueDate, book.availableUntil);
    if (problem) throw new LoanError(requesting ? 400 : 409, problem);
  }
  const updated = { ...loan, extension, extensionVersion: nextVersion, ...(approving ? { originalDueDate: loan.originalDueDate ?? loan.dueDate, dueDate: extension.requestedDueDate } : {}) };
  await db.send(new TransactWriteCommand({ TransactItems: [
    { Update: { TableName: config.loans, Key: { loanId: loan.loanId },
      UpdateExpression: `SET extension = :extension, extensionVersion = :next${approving ? ', dueDate = :newDue, originalDueDate = if_not_exists(originalDueDate, :due)' : ''}`,
      ConditionExpression: `#status = :borrowed AND campusId = :campus AND ownerId = :owner AND borrowerId = :borrower AND dueDate = :due AND ${loan.extensionVersion ? 'extensionVersion = :version' : '(attribute_not_exists(extensionVersion) OR extensionVersion = :version)'}`,
      ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':extension': extension, ':next': nextVersion, ':borrowed': 'BORROWED', ':campus': config.campusId, ':owner': loan.ownerId, ':borrower': loan.borrowerId, ':due': loan.dueDate, ':version': input.expectedVersion, ...(approving ? { ':newDue': extension.requestedDueDate } : {}) } } },
    { ConditionCheck: { TableName: config.books, Key: { copyId: loan.copyId }, ConditionExpression: `#status = :borrowed AND activeLoanId = :loan AND ownerId = :owner AND campusId = :campus${requesting || approving ? ' AND availableUntil >= :newDue' : ''}`, ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':borrowed': 'BORROWED', ':loan': loan.loanId, ':owner': loan.ownerId, ':campus': config.campusId, ...(requesting || approving ? { ':newDue': extension.requestedDueDate } : {}) } } },
    ...loanNotificationWrites(config.alerts, updated, requesting ? 'EXTENSION_REQUESTED' : approving ? 'EXTENSION_APPROVED' : 'EXTENSION_DECLINED', userId, `${extension.requestId}:${nextVersion}`, stamp),
  ] }));
  return { statusCode: 200, data: { loan: presentLoan(updated) } };
}
