import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { loanNotificationWrites } from './alerts.js';
import { TransactWriteCommand, UpdateCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { ensureJourneyRecord, journeyRecord } from './journey-record.js';
import { pickupSchema } from './validation.js';
import { loanDue, pickupDateProblem, PICKUP_CODE_ATTEMPTS, PICKUP_CODE_COOLDOWN_MS, PICKUP_CODE_LIFETIME_MS, type Loan } from '../../shared/loan-rules.js';

export interface StoredLoan extends Loan {
  pickupCodeHash?: string; pickupCodeSalt?: string; pickupCodeAttempts?: number; pickupCodeIssuedAt?: string;
}
export class LoanError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}
export function presentLoan(item: Record<string, any>): Loan {
  const { pickupCodeHash: _hash, pickupCodeSalt: _salt, pickupCodeAttempts: _attempts, pickupCodeIssuedAt: _issued, ...safe } = item;
  if (safe.status !== 'APPROVED') delete safe.pickupCodeExpiresAt;
  return { ...safe, ...loanDue(safe as Loan) } as Loan;
}
export function pickupPlanGuard(loan: Pick<Loan, 'pickupPlanVersion'>): string {
  return loan.pickupPlanVersion ? 'pickupPlanVersion = :planVersion' : '(attribute_not_exists(pickupPlanVersion) OR pickupPlanVersion = :planVersion)';
}
export function hashPickupCode(loanId: string, salt: string, code: string): string {
  return createHash('sha256').update(`${loanId}:${salt}:${code}`).digest('hex');
}
const privateCodeFields = 'pickupCodeHash, pickupCodeSalt, pickupCodeAttempts, pickupCodeExpiresAt, pickupCodeIssuedAt';

export async function handleHandover(action: 'pickup-code' | 'pickup' | 'return', loan: StoredLoan, body: unknown, userId: string, db: DynamoDBDocumentClient, config: { loans: string; books: string; campusId: string; journey?: string; alerts?: string; waitlist?: string }) {
  const { loans, books, campusId } = config;
  const now = new Date(); const stamp = now.toISOString();
  if (action === 'pickup-code') {
    if (loan.borrowerId !== userId) throw new LoanError(403, 'Only the borrower can generate the pickup code.');
    if (loan.status !== 'APPROVED') throw new LoanError(409, 'A pickup code requires an approved reservation.');
    const problem = pickupDateProblem(loan); if (problem) throw new LoanError(409, problem);
    if (loan.pickupCodeIssuedAt && now.getTime() - Date.parse(loan.pickupCodeIssuedAt) < PICKUP_CODE_COOLDOWN_MS) throw new LoanError(429, 'Wait 30 seconds before generating another code.');
    let code: string;
    do { code = randomInt(0, 1000000).toString().padStart(6, '0'); }
    while (loan.pickupCodeSalt && loan.pickupCodeHash === hashPickupCode(loan.loanId, loan.pickupCodeSalt, code));
    const salt = randomBytes(16).toString('hex'); const hash = hashPickupCode(loan.loanId, salt, code);
    const expiresAt = new Date(now.getTime() + PICKUP_CODE_LIFETIME_MS).toISOString();
    await db.send(new TransactWriteCommand({ TransactItems: [
      { Update: { TableName: loans, Key: { loanId: loan.loanId }, UpdateExpression: 'SET pickupCodeHash = :hash, pickupCodeSalt = :salt, pickupCodeAttempts = :zero, pickupCodeExpiresAt = :expires, pickupCodeIssuedAt = :now', ConditionExpression: `#status = :approved AND borrowerId = :borrower AND campusId = :campus AND (attribute_not_exists(pickupCodeIssuedAt) OR pickupCodeIssuedAt <= :cooldown) AND ${pickupPlanGuard(loan)}`, ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':planVersion': loan.pickupPlanVersion ?? 0, ':hash': hash, ':salt': salt, ':zero': 0, ':expires': expiresAt, ':now': stamp, ':approved': 'APPROVED', ':borrower': userId, ':campus': campusId, ':cooldown': new Date(now.getTime() - PICKUP_CODE_COOLDOWN_MS).toISOString() } } },
      { ConditionCheck: { TableName: books, Key: { copyId: loan.copyId }, ConditionExpression: '#status = :reserved AND activeLoanId = :loan AND ownerId = :owner AND campusId = :campus', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':reserved': 'RESERVED', ':loan': loan.loanId, ':owner': loan.ownerId, ':campus': campusId } } },
    ] }));
    return { statusCode: 200, data: { code, expiresAt, loan: presentLoan({ ...loan, pickupCodeExpiresAt: expiresAt }) } };
  }
  if (loan.ownerId !== userId) throw new LoanError(403, action === 'return' ? 'Only the owner can confirm receipt of the returned copy.' : 'Only the owner can confirm pickup.');
  if (action === 'return') {
    // Replays never touch a copy which might already have a newer reservation.
    if (loan.status === 'RETURNED') { if (config.journey) await ensureJourneyRecord(db, config.journey, loan); return { statusCode: 200, data: { loan: presentLoan(loan) } }; }
    if (loan.status !== 'BORROWED') throw new LoanError(409, 'Only a borrowed copy can be marked returned.');
    await db.send(new TransactWriteCommand({ TransactItems: [
      { Update: { TableName: loans, Key: { loanId: loan.loanId }, UpdateExpression: `SET #status = :returned, returnedAt = :now, returnedBy = :owner REMOVE ${privateCodeFields}`, ConditionExpression: '#status = :borrowed AND ownerId = :owner AND campusId = :campus AND dueDate = :due', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':due': loan.dueDate, ':returned': 'RETURNED', ':borrowed': 'BORROWED', ':now': stamp, ':owner': userId, ':campus': campusId } } },
      { Update: { TableName: books, Key: { copyId: loan.copyId }, UpdateExpression: `SET #status = :available, availabilityId = :cycle${config.waitlist ? ', waitlistPending = :pending' : ''} REMOVE activeLoanId, waitlistOffer`, ConditionExpression: '#status = :borrowed AND activeLoanId = :loan AND ownerId = :owner AND campusId = :campus', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ...(config.waitlist ? { ':pending': true } : {}), ':cycle': createHash('sha256').update(`availability:${loan.loanId}`).digest('hex'), ':available': 'AVAILABLE', ':borrowed': 'BORROWED', ':loan': loan.loanId, ':owner': userId, ':campus': campusId } } },
      ...(config.journey ? [{ Put: { TableName: config.journey, Item: journeyRecord(loan, stamp), ConditionExpression: 'attribute_not_exists(copyId) AND attribute_not_exists(entryId)' } }] : []),
      ...loanNotificationWrites(config.alerts, loan, 'RETURN_CONFIRMED', userId, 'return', stamp),
    ] }));
    return { statusCode: 200, data: { loan: presentLoan({ ...loan, status: 'RETURNED', returnedAt: stamp, returnedBy: userId, pickupCodeExpiresAt: undefined }) } };
  }
  const { code } = pickupSchema.parse(body);
  if (loan.status !== 'APPROVED') throw new LoanError(409, 'Pickup requires an approved reservation and cannot be confirmed twice.');
  const problem = pickupDateProblem(loan); if (problem) throw new LoanError(409, problem);
  if (!loan.pickupCodeHash || !loan.pickupCodeSalt || !loan.pickupCodeExpiresAt) throw new LoanError(409, 'Ask the borrower to generate a pickup code first.');
  if (loan.pickupCodeExpiresAt <= stamp) throw new LoanError(410, 'This pickup code has expired. Ask the borrower for a new one.');
  if ((loan.pickupCodeAttempts ?? 0) >= PICKUP_CODE_ATTEMPTS) throw new LoanError(429, 'Too many incorrect attempts. Ask the borrower to generate a new code.');
  const expectedHash = Buffer.from(loan.pickupCodeHash, 'hex'); const actualHash = Buffer.from(hashPickupCode(loan.loanId, loan.pickupCodeSalt, code), 'hex');
  const match = expectedHash.length === actualHash.length && timingSafeEqual(expectedHash, actualHash);
  const guard = `#status = :approved AND ownerId = :owner AND campusId = :campus AND pickupCodeHash = :hash AND pickupCodeSalt = :salt AND pickupCodeExpiresAt > :now AND pickupCodeAttempts < :limit AND ${pickupPlanGuard(loan)}`;
  const values = { ':planVersion': loan.pickupPlanVersion ?? 0, ':approved': 'APPROVED', ':owner': userId, ':campus': campusId, ':hash': loan.pickupCodeHash, ':salt': loan.pickupCodeSalt, ':now': stamp, ':limit': PICKUP_CODE_ATTEMPTS };
  if (!match) {
    try {
      await db.send(new UpdateCommand({ TableName: loans, Key: { loanId: loan.loanId }, UpdateExpression: 'SET pickupCodeAttempts = pickupCodeAttempts + :one', ConditionExpression: guard, ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ...values, ':one': 1 } }));
    } catch (error) {
      if ((error as Error).name === 'ConditionalCheckFailedException') throw new LoanError(409, 'The code changed or its attempt limit was reached. Refresh before trying again.');
      throw error;
    }
    throw new LoanError(400, 'Incorrect pickup code. Check the borrower’s current six-digit code.');
  }
  await db.send(new TransactWriteCommand({ TransactItems: [
    { Update: { TableName: loans, Key: { loanId: loan.loanId }, UpdateExpression: `SET #status = :borrowed, pickedUpAt = :now, pickupConfirmedBy = :owner REMOVE ${privateCodeFields}`, ConditionExpression: guard, ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ...values, ':borrowed': 'BORROWED' } } },
    { Update: { TableName: books, Key: { copyId: loan.copyId }, UpdateExpression: 'SET #status = :borrowed', ConditionExpression: '#status = :reserved AND activeLoanId = :loan AND ownerId = :owner AND campusId = :campus', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':borrowed': 'BORROWED', ':reserved': 'RESERVED', ':loan': loan.loanId, ':owner': userId, ':campus': campusId } } },
    ...loanNotificationWrites(config.alerts, loan, 'PICKUP_COMPLETED', userId, 'pickup', stamp),
  ] }));
  return { statusCode: 200, data: { loan: presentLoan({ ...loan, status: 'BORROWED', pickedUpAt: stamp, pickupConfirmedBy: userId, pickupCodeExpiresAt: undefined }) } };
}
