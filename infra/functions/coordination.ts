import { z } from 'zod';
import { loanNotificationWrites } from './alerts.js';
import { TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { pickupMeetingProblem, type PickupPlan } from '../../shared/loan-rules.js';
import { LoanError, presentLoan, pickupPlanGuard, type StoredLoan } from './pickup.js';

const version = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1);
export const proposalSchema = z.object({ proposalId: z.uuid(), expectedVersion: version, at: z.iso.datetime({ offset: true }), location: z.string().trim().min(3).max(120), note: z.string().trim().max(240).default('') }).strict();
export const confirmationSchema = z.object({ proposalId: z.uuid(), expectedVersion: version }).strict();
const codeFields = 'pickupCodeHash, pickupCodeSalt, pickupCodeAttempts, pickupCodeExpiresAt, pickupCodeIssuedAt';

export async function handleCoordination(action: 'pickup-proposal' | 'pickup-agreement', loan: StoredLoan, body: unknown, userId: string, db: DynamoDBDocumentClient, config: { loans: string; books: string; campusId: string; alerts?: string }) {
  if (loan.campusId !== config.campusId || ![loan.ownerId, loan.borrowerId].includes(userId)) throw new LoanError(404, 'Request not found.');
  if (loan.status !== 'APPROVED') throw new LoanError(409, 'Pickup arrangements can change only before an approved copy is handed over.');
  const input = action === 'pickup-proposal' ? proposalSchema.parse(body) : confirmationSchema.parse(body);
  const current = loan.pickupPlan; const now = new Date(); let plan: PickupPlan;
  if (action === 'pickup-proposal') {
    const proposal = proposalSchema.parse(input);
    const at = new Date(proposal.at).toISOString();
    if (current?.proposalId === proposal.proposalId) {
      if (current.proposedBy === userId && current.at === at && current.location === proposal.location && current.note === proposal.note) return { statusCode: 200, data: { loan: presentLoan(loan) } };
      throw new LoanError(409, 'This proposal identifier is already in use. Refresh and create a new proposal.');
    }
    const problem = pickupMeetingProblem(at, loan, now); if (problem) throw new LoanError(400, problem);
    plan = { proposalId: proposal.proposalId, at, location: proposal.location, note: proposal.note, state: 'PROPOSED', proposedBy: userId, proposedAt: now.toISOString() };
  } else {
    if (!current || current.proposalId !== input.proposalId) throw new LoanError(409, 'This proposal changed. Refresh before confirming.');
    if (current.proposedBy === userId) throw new LoanError(403, 'The other reader must confirm your proposal.');
    if (current.state === 'CONFIRMED' && current.confirmedBy === userId) return { statusCode: 200, data: { loan: presentLoan(loan) } };
    const problem = pickupMeetingProblem(current.at, loan, now); if (problem) throw new LoanError(409, `${problem} Suggest another time.`);
    plan = { ...current, state: 'CONFIRMED', confirmedBy: userId, confirmedAt: now.toISOString() };
  }
  if ((loan.pickupPlanVersion ?? 0) !== input.expectedVersion) throw new LoanError(409, 'The pickup arrangements changed. Refresh and try again.');
  const nextVersion = input.expectedVersion + 1;
  await db.send(new TransactWriteCommand({ TransactItems: [
    { Update: { TableName: config.loans, Key: { loanId: loan.loanId },
      UpdateExpression: `SET pickupPlan = :plan, pickupPlanVersion = :next REMOVE ${codeFields}`,
      ConditionExpression: `#status = :approved AND campusId = :campus AND (ownerId = :user OR borrowerId = :user) AND ${pickupPlanGuard(loan)}`,
      ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':plan': plan, ':next': nextVersion, ':approved': 'APPROVED', ':campus': config.campusId, ':user': userId, ':planVersion': input.expectedVersion } } },
    { ConditionCheck: { TableName: config.books, Key: { copyId: loan.copyId }, ConditionExpression: '#status = :reserved AND activeLoanId = :loan AND ownerId = :owner AND campusId = :campus', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':reserved': 'RESERVED', ':loan': loan.loanId, ':owner': loan.ownerId, ':campus': config.campusId } } },
    ...loanNotificationWrites(config.alerts, { ...loan, pickupPlan: plan, pickupPlanVersion: nextVersion }, action === 'pickup-proposal' ? 'PICKUP_PROPOSED' : 'PICKUP_CONFIRMED', userId, String(nextVersion), now.toISOString()),
  ] }));
  const { pickupCodeHash: _hash, pickupCodeSalt: _salt, pickupCodeAttempts: _attempts, pickupCodeExpiresAt: _expires, pickupCodeIssuedAt: _issued, ...safe } = loan;
  return { statusCode: 200, data: { loan: presentLoan({ ...safe, pickupPlan: plan, pickupPlanVersion: nextVersion }) } };
}
