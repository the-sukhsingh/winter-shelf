import { createHash } from 'node:crypto';
import { PutCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { Loan } from '../../shared/loan-rules.js';
export function journeyRecord(loan: Loan, returnedAt: string) {
  return {
    copyId: loan.copyId, entryId: `${returnedAt}#${createHash('sha256').update(loan.loanId).digest('hex')}`,
    campusId: loan.campusId, loanId: loan.loanId, borrowerId: loan.borrowerId,
    returnedAt, noteVersion: loan.journeyNoteVersion ?? 0,
    ...(loan.journeyNote?.text ? { note: loan.journeyNote, noteAuthorName: loan.journeyNote.shareName ? loan.borrowerName : undefined } : {}),
  };
}
export async function ensureJourneyRecord(db: DynamoDBDocumentClient, table: string, loan: Loan) {
  if (loan.status !== 'RETURNED' || !loan.returnedAt) return;
  try { await db.send(new PutCommand({ TableName: table, Item: journeyRecord(loan, loan.returnedAt), ConditionExpression: 'attribute_not_exists(copyId) AND attribute_not_exists(entryId)' })); }
  catch (error) { if ((error as Error).name !== 'ConditionalCheckFailedException') throw error; }
}
