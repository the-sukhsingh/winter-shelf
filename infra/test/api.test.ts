import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';

vi.mock('../functions/book-geocoding.js', () => ({ geocodeBookLocation: vi.fn().mockResolvedValue(undefined) }));
const mocks = vi.hoisted(() => ({ send: vi.fn(), head: vi.fn() }));
vi.mock('@aws-sdk/lib-dynamodb', async importOriginal => {
  const original = await importOriginal<typeof import('@aws-sdk/lib-dynamodb')>();
  return { ...original, DynamoDBDocumentClient: { from: () => ({ send: mocks.send }) } };
});
vi.mock('@aws-sdk/client-s3', async importOriginal => {
  const original = await importOriginal<typeof import('@aws-sdk/client-s3')>();
  return { ...original, S3Client: class { send = mocks.head; } };
});
vi.stubEnv('USERS_TABLE', 'users');
vi.stubEnv('BOOKS_TABLE', 'books');
vi.stubEnv('CAMPUS_ID', 'campus-001');
vi.stubEnv('PHOTOS_BUCKET', 'photos');
const { handler } = await import('../functions/api.js');

const book = { location: {state:'Maharashtra',city:'Mumbai',area:'Andheri'}, copyId: 'b4a357cd-20ca-48d5-897d-1fc60db60c20', title: 'The Hobbit', author: 'Tolkien', category: 'Fantasy', condition: 'Good', pickupLocation: 'Library', availableFrom: '2026-12-20', availableUntil: '2027-01-10' };
function event(routeKey: string, body?: unknown, sub: string | undefined = 'alice') {
  return { routeKey, body: body ? JSON.stringify(body) : undefined, requestContext: { requestId: 'test', http: { method: routeKey.split(' ')[0] }, authorizer: { jwt: { claims: { sub }, scopes: [] } } } } as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;
}
async function call(input: ReturnType<typeof event>) {
  return await handler(input, {} as never, () => {}) as { statusCode: number; body: string };
}
beforeEach(() => { mocks.send.mockReset(); mocks.head.mockReset(); });
describe('API authorization and persistence boundaries', () => {
  it('rejects requests without an authenticated subject', async () => {
    const input = event('GET /me'); delete input.requestContext.authorizer.jwt.claims.sub;
    expect((await call(input)).statusCode).toBe(401);
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it('rejects ownership injection', async () => {
    expect((await call(event('POST /books', { ...book, ownerId: 'bob' }))).statusCode).toBe(400);
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it('requires a profile before publishing', async () => {
    mocks.send.mockResolvedValueOnce({});
    expect((await call(event('POST /books', book))).statusCode).toBe(409);
  });
  it('rejects a different user’s photo', async () => {
    mocks.send.mockResolvedValueOnce({ Item: { displayName: 'Alice' } });
    expect((await call(event('POST /books', { ...book, photoKey: 'users/bob/abc-123.jpeg' }))).statusCode).toBe(403);
    expect(mocks.head).not.toHaveBeenCalled();
  });
  it('derives ownership and campus server-side and conditionally creates a copy', async () => {
    mocks.send.mockResolvedValueOnce({ Item: { displayName: 'Alice' } }).mockResolvedValueOnce({});
    const result = await call(event('POST /books', book));
    expect(result.statusCode).toBe(201);
    expect(JSON.parse(result.body).book).toMatchObject({ ownerId: 'alice', campusId: 'campus-001', status: 'AVAILABLE' });
    expect(mocks.send.mock.calls[1][0].input).toMatchObject({ ConditionExpression: 'attribute_not_exists(copyId)' });
  });
  it('turns duplicate listing writes into a recoverable conflict', async () => {
    mocks.send.mockResolvedValueOnce({ Item: { displayName: 'Alice' } }).mockRejectedValueOnce(Object.assign(new Error(), { name: 'ConditionalCheckFailedException' }));
    expect((await call(event('POST /books', book))).statusCode).toBe(409);
  });
  it('hides books outside the configured campus', async () => {
    mocks.send.mockResolvedValueOnce({ Item: { ...book, campusId: 'another-campus' } });
    const input = event('GET /books/{copyId}'); input.pathParameters = { copyId: book.copyId };
    expect((await call(input)).statusCode).toBe(404);
  });
  it('never returns an internal exception message', async () => {
    mocks.send.mockRejectedValueOnce(new Error('secret database internals'));
    const result = await call(event('GET /me'));
    expect(result.statusCode).toBe(500);
    expect(result.body).not.toContain('secret');
  });
});

describe('location browsing and migration', () => {
  it('requires a state to browse and does not query the old campus catalog', async () => {
    expect((await call(event('GET /books'))).statusCode).toBe(400);
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it('queries the whole state and retains pagination even when a filtered page is empty', async () => {
    const key = {copyId:'next', stateKey:'["campus-001","maharashtra"]', createdAt:'now'};
    mocks.send.mockResolvedValueOnce({Items:[], LastEvaluatedKey:key});
    const input = event('GET /books'); input.queryStringParameters = {state:' Maharashtra ', city:' MUMBAI ', area:' Andheri '};
    const result = await call(input);
    expect(result.statusCode).toBe(200); expect(JSON.parse(result.body).nextCursor).toBeTruthy();
    expect(mocks.send.mock.calls[0][0].input).toMatchObject({IndexName:'stateKey-createdAt', FilterExpression:'cityKey = :city AND areaKey = :area', ExpressionAttributeValues:{':value':key.stateKey, ':city':'mumbai', ':area':'andheri'}});
  });
  it('supports state-wide browsing without a city filter', async () => {
    mocks.send.mockResolvedValueOnce({Items:[]}); const input = event('GET /books'); input.queryStringParameters = {state:'Maharashtra'};
    expect((await call(input)).statusCode).toBe(200);
    expect(mocks.send.mock.calls[0][0].input.FilterExpression).toBeUndefined();
  });
  it('rejects a cursor from a different state', async () => {
    const input = event('GET /books'); input.queryStringParameters = {state:'Punjab', cursor:Buffer.from(JSON.stringify({copyId:'next',stateKey:'["campus-001","maharashtra"]',createdAt:'now'})).toString('base64url')};
    expect((await call(input)).statusCode).toBe(400); expect(mocks.send).not.toHaveBeenCalled();
  });
  it('stores the location of the physical copy independently of the owner profile', async () => {
    mocks.send.mockResolvedValueOnce({Item:{displayName:'Alice',location:{state:'Punjab',city:'Ludhiana'}}}).mockResolvedValueOnce({});
    const result = await call(event('POST /books', book));
    expect(JSON.parse(result.body).book).toMatchObject({location:book.location, stateKey:'["campus-001","maharashtra"]',cityKey:'mumbai',areaKey:'andheri'});
  });
  it('requires a location when saving a profile', async () => {
    expect((await call(event('PUT /me',{displayName:'Alice'}))).statusCode).toBe(400); expect(mocks.send).not.toHaveBeenCalled();
  });
  it('guards location migration by owner, tenant and reservation state', async () => {
    mocks.send.mockRejectedValueOnce(Object.assign(new Error(),{name:'ConditionalCheckFailedException'}));
    const input = event('PUT /books/{copyId}/location',book.location); input.pathParameters={copyId:book.copyId};
    expect((await call(input)).statusCode).toBe(409);
    const command = mocks.send.mock.calls[0][0].input;
    expect(command.ConditionExpression).toContain('ownerId = :user AND campusId = :campus');
    expect(command.ConditionExpression).toContain('attribute_not_exists(activeLoanId)');
    expect(command.ConditionExpression).toContain('attribute_not_exists(waitlistOffer)');
  });
});
