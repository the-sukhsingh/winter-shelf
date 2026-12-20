import { reconcileOffers } from './waitlist-offers.js';
import { createHash } from 'node:crypto';
import { handleCoordination } from './coordination.js';
import { handleExtension } from './extensions.js';
import { loanNotificationWrites } from './alerts.js';
import { GetCommand, QueryCommand, TransactWriteCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { loanSchema, decodeCursor, encodeCursor } from './validation.js';
import { loanDateProblem, type Loan } from '../../shared/loan-rules.js';
import { handleHandover, presentLoan, LoanError, type StoredLoan } from './pickup.js';
export { LoanError } from './pickup.js';
interface Config { loans: string; books: string; users: string; campusId: string; journey?: string; alerts?: string; waitlist?: string }
export async function handleLoans(event: APIGatewayProxyEventV2WithJWTAuthorizer, body: unknown, userId: string, db: DynamoDBDocumentClient, config: Config): Promise<{ statusCode: number; data: unknown } | undefined> {
  const { loans, books, users, campusId } = config;
  const route = event.routeKey;
  const read = async (table: string, key: Record<string, string>) => (await db.send(new GetCommand({ TableName: table, Key: key, ConsistentRead: true }))).Item;
  if (route === 'POST /loans') {
    const input = loanSchema.parse(body);
    const existing = await read(loans, { loanId: input.loanId });
    if (existing) {
      if (existing.campusId === campusId && existing.borrowerId === userId && existing.copyId === input.copyId && existing.pickupDate === input.pickupDate && (existing.originalDueDate ?? existing.dueDate) === input.dueDate && existing.waitlistOfferId === input.offerId) return { statusCode: 200, data: { loan: presentLoan(existing) } };
      throw new LoanError(409, 'This request identifier is already in use. Open a new request.');
    }
    let book = await read(books, { copyId: input.copyId });
    if (book?.campusId === campusId && config.waitlist && config.alerts && (book.waitlistPending || (book.waitlistOffer?.state === 'OFFERED' && book.waitlistOffer.expiresAt <= new Date().toISOString()))) {
      await reconcileOffers(db, { books, waitlist: config.waitlist, alerts: config.alerts, users, campusId }, input.copyId); book = await read(books, { copyId: input.copyId });
    }
    if (!book || book.campusId !== campusId) throw new LoanError(404, 'Book not found.');
    if (book.ownerId === userId) throw new LoanError(400, 'You cannot borrow your own copy.');
    if (book.status !== 'AVAILABLE' || book.activeLoanId) throw new LoanError(409, 'This copy is currently reserved or borrowed.');
    const offer = book.waitlistOffer; let claimStamp = new Date().toISOString();
    if (book.waitlistPending) throw new LoanError(409, 'The next waitlist offer is being prepared. Refresh in a moment.');
    if (offer && (offer.state !== 'OFFERED' || offer.userId !== userId || offer.offerId !== input.offerId || offer.expiresAt <= claimStamp)) throw new LoanError(409, 'This copy is held for a waitlist offer. Only its recipient can claim it before the deadline.');
    if (!offer && input.offerId) throw new LoanError(409, 'This waitlist offer is no longer active. Refresh the copy.');
    const problem = loanDateProblem(input.pickupDate, input.dueDate, book as { availableFrom: string; availableUntil: string });
    if (problem) throw new LoanError(400, problem);
    const profile = await read(users, { userId });
    if (!profile || profile.campusId !== campusId) throw new LoanError(409, 'Create your campus profile before requesting a book.');
    claimStamp = new Date().toISOString();
    const { offerId, ...requestInput } = input;
    const loan: Loan = { ...requestInput, ...(offerId ? { waitlistOfferId: offerId } : {}), ownerId: book.ownerId, borrowerId: userId, ownerName: book.ownerName, borrowerName: profile.displayName, campusId, titleSnapshot: book.title, pickupLocation: book.pickupLocation, status: 'REQUESTED', createdAt: new Date().toISOString() };
    await db.send(new TransactWriteCommand({ TransactItems: [
      ...(offer ? [
        { Update: { TableName: books, Key: { copyId: input.copyId }, UpdateExpression: 'SET waitlistOffer.#state = :claimed, waitlistOffer.loanId = :loan, waitlistOffer.claimedAt = :now',
          ConditionExpression: '#status = :available AND attribute_not_exists(activeLoanId) AND attribute_not_exists(waitlistPending) AND campusId = :campus AND ownerId = :owner AND availableFrom <= :pickup AND availableUntil >= :due AND waitlistOffer.offerId = :offer AND waitlistOffer.userId = :user AND waitlistOffer.#state = :offered AND waitlistOffer.expiresAt > :now',
          ExpressionAttributeNames: { '#status': 'status', '#state': 'state' }, ExpressionAttributeValues: { ':claimed': 'CLAIMED', ':loan': input.loanId, ':now': claimStamp, ':available': 'AVAILABLE', ':campus': campusId, ':owner': book.ownerId, ':pickup': input.pickupDate, ':due': input.dueDate, ':offer': offerId!, ':user': userId, ':offered': 'OFFERED' } } },
        { ConditionCheck: { TableName: config.waitlist!, Key: { copyId: input.copyId, userId }, ConditionExpression: 'campusId = :campus AND joinId = :join', ExpressionAttributeValues: { ':campus': campusId, ':join': offer.joinId } } },
      ] : [{ ConditionCheck: { TableName: books, Key: { copyId: input.copyId }, ConditionExpression: '#status = :available AND attribute_not_exists(activeLoanId) AND attribute_not_exists(waitlistOffer) AND attribute_not_exists(waitlistPending) AND ownerId = :owner AND campusId = :campus AND availableFrom <= :pickup AND availableUntil >= :due', ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ':available': 'AVAILABLE', ':owner': book.ownerId, ':campus': campusId, ':pickup': input.pickupDate, ':due': input.dueDate } } }]),
      { Put: { TableName: loans, Item: loan, ConditionExpression: 'attribute_not_exists(loanId)' } },
      ...loanNotificationWrites(config.alerts, loan, 'REQUEST_RECEIVED', userId, 'request', loan.createdAt),
    ] }));
    return { statusCode: 201, data: { loan: presentLoan(loan) } };
  }
  if (route === 'GET /me/loans' || route === 'GET /me/incoming') {
    const field = route === 'GET /me/loans' ? 'borrowerId' : 'ownerId';
    let cursor: Record<string, string> | undefined;
    try {
      cursor = decodeCursor(event.queryStringParameters?.cursor);
      if (cursor && (cursor[field] !== userId || !cursor.loanId || !cursor.createdAt || Object.keys(cursor).some(k => !['loanId', field, 'createdAt'].includes(k)))) throw new Error();
    } catch { throw new LoanError(400, 'Invalid page cursor.'); }
    const result = await db.send(new QueryCommand({ TableName: loans, IndexName: `${field}-createdAt`, KeyConditionExpression: '#party = :user', ExpressionAttributeNames: { '#party': field }, ExpressionAttributeValues: { ':user': userId }, ScanIndexForward: false, Limit: 24, ExclusiveStartKey: cursor }));
    return { statusCode: 200, data: { loans: (result.Items ?? []).filter(item => item.campusId === campusId).map(presentLoan), nextCursor: encodeCursor(result.LastEvaluatedKey) } };
  }
  const action = (['approve', 'decline', 'cancel'] as const).find(value => route === `POST /loans/{loanId}/${value}`);
  const coordination = (['pickup-proposal', 'pickup-agreement'] as const).find(value => route === `POST /loans/{loanId}/${value}`);
  const handover = (['pickup-code', 'pickup', 'return'] as const).find(value => route === `POST /loans/{loanId}/${value}`);
  const extension = (['extension-request', 'extension-approve', 'extension-decline'] as const).find(value => route === `POST /loans/{loanId}/${value}`);
  if (route !== 'GET /loans/{loanId}' && !action && !handover && !coordination && !extension) return undefined;
  const loan = await read(loans, { loanId: event.pathParameters?.loanId ?? '' }) as StoredLoan | undefined;
  if (!loan || loan.campusId !== campusId || (loan.ownerId !== userId && loan.borrowerId !== userId)) throw new LoanError(404, 'Request not found.');
  if (coordination) return handleCoordination(coordination, loan, body, userId, db, config);
  if (extension) return handleExtension(extension, loan, body, userId, db, config);
  if (handover) return handleHandover(handover, loan, body, userId, db, config);
  if (!action) return { statusCode: 200, data: { loan: presentLoan(loan) } };
  if ((action === 'approve' || action === 'decline') && loan.ownerId !== userId) throw new LoanError(403, 'Only this copy’s owner can approve or decline requests.');
  const target = { approve: 'APPROVED', decline: 'DECLINED', cancel: 'CANCELLED' }[action];
  // Replays return the recorded result, without touching a later reservation.
  if (loan.status === target) return { statusCode: 200, data: { loan: presentLoan(loan) } };
  if (action === 'cancel' ? !['REQUESTED', 'APPROVED'].includes(loan.status) : loan.status !== 'REQUESTED') throw new LoanError(409, 'This request has already changed. Refresh to see its current status.');
  if (action === 'approve') {
    let book = await read(books, { copyId: loan.copyId });
    if (book?.campusId === campusId && config.waitlist && config.alerts && book.waitlistPending) { await reconcileOffers(db, { books, waitlist: config.waitlist, alerts: config.alerts, users, campusId }, loan.copyId); book = await read(books, { copyId: loan.copyId }); }
    if (!book || book.campusId !== campusId || book.ownerId !== userId) throw new LoanError(404, 'Book not found.');
    const problem = loanDateProblem(loan.pickupDate, loan.dueDate, book as { availableFrom: string; availableUntil: string });
    if (problem) throw new LoanError(409, `${problem} Ask the borrower to send a new request.`);
  }
  const claimBook = loan.waitlistOfferId && loan.status === 'REQUESTED' ? await read(books, { copyId: loan.copyId }) : undefined;
  const claimed = claimBook?.waitlistOffer;
  if (loan.waitlistOfferId && loan.status === 'REQUESTED' && (!claimed || claimed.offerId !== loan.waitlistOfferId || claimed.loanId !== loan.loanId || claimed.state !== 'CLAIMED' || claimed.userId !== loan.borrowerId)) throw new LoanError(409, 'This claimed offer changed. Refresh your requests.');
  const now = new Date().toISOString();
  const stamp = { approve: 'approvedAt', decline: 'declinedAt', cancel: 'cancelledAt' }[action];
  const values: Record<string, string> = { ':next': target, ':expected': loan.status, ':now': now, ':user': userId, ':campus': campusId };
  if (action === 'cancel') values[':by'] = userId;
  const transaction: NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]['TransactItems']> = [{ Update: {
    TableName: loans, Key: { loanId: loan.loanId },
    UpdateExpression: `SET #status = :next, ${stamp} = :now${action === 'cancel' ? ', cancelledBy = :by REMOVE pickupCodeHash, pickupCodeSalt, pickupCodeAttempts, pickupCodeExpiresAt, pickupCodeIssuedAt' : ''}`,
    ConditionExpression: `#status = :expected AND campusId = :campus AND ${action === 'cancel' ? '(ownerId = :user OR borrowerId = :user)' : 'ownerId = :user'}`,
    ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: values,
  } }];
  if (action === 'approve') transaction.push({ Update: {
    TableName: books, Key: { copyId: loan.copyId }, UpdateExpression: 'SET #status = :reserved, activeLoanId = :loan REMOVE waitlistOffer',
    ConditionExpression: `#status = :available AND attribute_not_exists(activeLoanId) AND attribute_not_exists(waitlistPending) AND ownerId = :owner AND campusId = :campus AND availableFrom <= :pickup AND availableUntil >= :due AND ${loan.waitlistOfferId ? 'waitlistOffer.offerId = :offer AND waitlistOffer.loanId = :loan AND waitlistOffer.#state = :claimed' : 'attribute_not_exists(waitlistOffer)'}`,
    ExpressionAttributeNames: { '#status': 'status', ...(loan.waitlistOfferId ? { '#state': 'state' } : {}) }, ExpressionAttributeValues: { ...(loan.waitlistOfferId ? { ':offer': loan.waitlistOfferId, ':claimed': 'CLAIMED' } : {}), ':reserved': 'RESERVED', ':available': 'AVAILABLE', ':loan': loan.loanId, ':owner': userId, ':campus': campusId, ':pickup': loan.pickupDate, ':due': loan.dueDate },
  } });
  if (loan.waitlistOfferId && loan.status === 'REQUESTED' && action !== 'approve') {
    transaction.push({ Update: { TableName: books, Key: { copyId: loan.copyId }, UpdateExpression: 'SET waitlistPending = :pending REMOVE waitlistOffer ADD waitlistRevision :one', ConditionExpression: '#status = :available AND campusId = :campus AND waitlistOffer.offerId = :offer AND waitlistOffer.loanId = :loan AND waitlistOffer.#state = :claimed', ExpressionAttributeNames: { '#status': 'status', '#state': 'state' }, ExpressionAttributeValues: { ':pending': true, ':one': 1, ':available': 'AVAILABLE', ':campus': campusId, ':offer': loan.waitlistOfferId, ':loan': loan.loanId, ':claimed': 'CLAIMED' } } }, { Delete: { TableName: config.waitlist!, Key: { copyId: loan.copyId, userId: loan.borrowerId }, ConditionExpression: 'joinId = :join', ExpressionAttributeValues: { ':join': claimed!.joinId } } });
  }
  if (action === 'cancel' && loan.status === 'APPROVED') transaction.push({ Update: {
    TableName: books, Key: { copyId: loan.copyId }, UpdateExpression: `SET #status = :available, availabilityId = :cycle${config.waitlist ? ', waitlistPending = :pending' : ''} REMOVE activeLoanId, waitlistOffer`,
    ConditionExpression: '#status = :reserved AND activeLoanId = :loan AND ownerId = :owner AND campusId = :campus',
    ExpressionAttributeNames: { '#status': 'status' }, ExpressionAttributeValues: { ...(config.waitlist ? { ':pending': true } : {}), ':cycle': createHash('sha256').update(`availability:${loan.loanId}`).digest('hex'), ':available': 'AVAILABLE', ':reserved': 'RESERVED', ':loan': loan.loanId, ':owner': loan.ownerId, ':campus': campusId },
  } });
  if (action === 'approve' && config.waitlist) transaction.push({ Delete: { TableName: config.waitlist, Key: { copyId: loan.copyId, userId: loan.borrowerId } } });
  transaction.push(...loanNotificationWrites(config.alerts, loan, action === 'approve' ? 'REQUEST_APPROVED' : action === 'decline' ? 'REQUEST_DECLINED' : 'RESERVATION_CANCELLED', userId, action, now));
  await db.send(new TransactWriteCommand({ TransactItems: transaction }));
  return { statusCode: 200, data: { loan: presentLoan({ ...loan, status: target, [stamp]: now, ...(action === 'cancel' ? { cancelledBy: userId } : {}) }) } };
}

export function isLoanConflict(error: unknown): boolean {
  const e = error as { name?: string; CancellationReasons?: { Code?: string }[] };
  return e.name === 'TransactionConflictException' || (e.name === 'TransactionCanceledException' && !!e.CancellationReasons?.some(r => r.Code === 'ConditionalCheckFailed' || r.Code === 'TransactionConflict'));
}
