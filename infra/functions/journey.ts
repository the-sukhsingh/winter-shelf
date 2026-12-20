import { z } from 'zod';
import { GetCommand, QueryCommand, TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import type { Loan } from '../../shared/loan-rules.js';
import type { JourneyEntry, JourneyNote } from '../../shared/journey-rules.js';
import { LoanError, presentLoan } from './pickup.js';
import { ensureJourneyRecord, journeyRecord } from './journey-record.js';
import { decodeCursor, encodeCursor } from './validation.js';
export const journeyNoteSchema = z.object({ text: z.string().trim().max(500), shareName: z.boolean().default(false), expectedVersion: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1) }).strict();

export function publicJourneyEntry(item: Record<string, any>): JourneyEntry {
  return { entryId: item.entryId, returnedAt: item.returnedAt, ...(item.note?.text ? { note: { text: item.note.text, updatedAt: item.note.updatedAt, ...(item.note.shareName === true && item.noteAuthorName ? { readerName: item.noteAuthorName } : {}) } } : {}) };
}
export async function handleJourney(event: APIGatewayProxyEventV2WithJWTAuthorizer, body: unknown, userId: string, db: DynamoDBDocumentClient, config: { books: string; loans: string; journey: string; campusId: string }) {
  const read = async (table: string, key: Record<string,string>) => (await db.send(new GetCommand({ TableName: table, Key: key, ConsistentRead: true }))).Item;
  if (event.routeKey === 'GET /books/{copyId}/journey') {
    const copyId = event.pathParameters?.copyId ?? '';
    const copy = await read(config.books, { copyId });
    if (!copy || copy.campusId !== config.campusId) throw new LoanError(404, 'Book not found.');
    let cursor: Record<string,string> | undefined;
    try {
      cursor = decodeCursor(event.queryStringParameters?.cursor);
      if (cursor && (cursor.copyId !== copyId || !cursor.entryId || Object.keys(cursor).some(key => !['copyId','entryId'].includes(key)))) throw new Error();
    } catch { throw new LoanError(400, 'Invalid journey page cursor.'); }
    const result = await db.send(new QueryCommand({ TableName: config.journey, KeyConditionExpression: 'copyId = :copy', ExpressionAttributeValues: { ':copy': copyId }, ConsistentRead: true, ScanIndexForward: false, Limit: 12, ExclusiveStartKey: cursor }));
    return { statusCode: 200, data: { entries: (result.Items ?? []).filter(item => item.campusId === config.campusId).map(publicJourneyEntry), nextCursor: encodeCursor(result.LastEvaluatedKey) } };
  }
  if (event.routeKey !== 'POST /loans/{loanId}/journey-note') return undefined;
  const loan = await read(config.loans, { loanId: event.pathParameters?.loanId ?? '' }) as Loan | undefined;
  if (!loan || loan.campusId !== config.campusId || ![loan.borrowerId,loan.ownerId].includes(userId)) throw new LoanError(404, 'Borrowing record not found.');
  if (loan.borrowerId !== userId) throw new LoanError(403, 'Only this loan’s borrower can leave its reader note.');
  if (loan.status !== 'RETURNED' || !loan.returnedAt) throw new LoanError(409, 'Leave a reader note after the owner confirms this book’s return.');
  const input = journeyNoteSchema.parse(body);
  const shareName = !!input.text && input.shareName;
  if ((loan.journeyNote?.text ?? '') === input.text && (loan.journeyNote?.shareName ?? false) === shareName) return { statusCode: 200, data: { loan: presentLoan(loan) } };
  if ((loan.journeyNoteVersion ?? 0) !== input.expectedVersion) throw new LoanError(409, 'Your reader note changed. Refresh before saving again.');
  await ensureJourneyRecord(db, config.journey, loan);
  const note: JourneyNote = { text: input.text, shareName, updatedAt: new Date().toISOString() };
  const nextVersion = input.expectedVersion + 1;
  const entry = journeyRecord(loan, loan.returnedAt);
  await db.send(new TransactWriteCommand({ TransactItems: [
    { Update: { TableName: config.loans, Key: { loanId: loan.loanId }, UpdateExpression: 'SET journeyNote = :note, journeyNoteVersion = :next', ConditionExpression: '#status = :returned AND borrowerId = :user AND campusId = :campus AND (attribute_not_exists(journeyNoteVersion) OR journeyNoteVersion = :version)', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':note': note, ':next': nextVersion, ':returned': 'RETURNED', ':user': userId, ':campus': config.campusId, ':version': input.expectedVersion } } },
    { Update: { TableName: config.journey, Key: { copyId: loan.copyId, entryId: entry.entryId }, UpdateExpression: shareName ? 'SET #note = :note, noteVersion = :next, noteAuthorName = :name' : 'SET #note = :note, noteVersion = :next REMOVE noteAuthorName', ConditionExpression: 'loanId = :loan AND borrowerId = :user AND campusId = :campus AND noteVersion = :version', ExpressionAttributeNames: { '#note': 'note' }, ExpressionAttributeValues: { ':note': note, ':next': nextVersion, ':loan': loan.loanId, ':user': userId, ':campus': config.campusId, ':version': input.expectedVersion, ...(shareName ? { ':name': loan.borrowerName } : {}) } } },
  ] }));
  return { statusCode: 200, data: { loan: presentLoan({ ...loan, journeyNote: note, journeyNoteVersion: nextVersion }) } };
}
