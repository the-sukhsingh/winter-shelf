import { describe, it, expect, vi } from 'vitest';
import { bookTitleKey, normalizeBookText, wishMatches, type Wish } from '../../shared/wishlist-rules.js';
import { handleWishes, matchBook, matchWish, recordMatch } from '../functions/wishes.js';

const location = {state:'Maharashtra',city:'Mumbai',area:'Andheri'};
const config = { wishes:'wishes', notifications:'notifications', books:'books', users:'users', campusId:'campus' };
const wish: Wish = { wishId:'wish', userId:'reader', displayName:'Reader', title:'The Snow Queen', author:'Hans Christian Andersen', note:'Winter read', titleKey:bookTitleKey('campus','The Snow Queen'), campusId:'campus', status:'OPEN', createdAt:'2026-12-18T00:00:00Z' };
const book = { copyId:'copy', title:'THE SNOW—QUEEN!', author:'Hans Christian Andersen', ownerId:'owner', ownerName:'Owner', campusId:'campus', status:'AVAILABLE', availableUntil:'2099-01-01' };
const event = (routeKey: string, pathParameters = {}, queryStringParameters = {}) => ({ routeKey, pathParameters, queryStringParameters }) as any;
const fakeDb = (...results: any[]) => ({ send: vi.fn().mockImplementation(async () => { const value = results.shift(); if (value instanceof Error) throw value; return value ?? {}; }) }) as any;

describe('wishlist matching', () => {
  it('normalizes accents, punctuation and spacing without fuzzy title guesses', () => {
    expect(normalizeBookText('  CAFÉ: A Tale! ')).toBe('cafe a tale');
    expect(wishMatches(wish, book, '2026-12-18')).toBe(true);
    expect(wishMatches(wish, { ...book, title:'Snow Queen' }, '2026-12-18')).toBe(false);
    expect(wishMatches({ ...wish, author:undefined }, { ...book, author:'Another edition' }, '2026-12-18')).toBe(true);
    expect(wishMatches(wish, { ...book, author:'Another writer' }, '2026-12-18')).toBe(false);
  });
  it('excludes closed wishes, self-owned, other campus, expired and reserved copies', () => {
    expect(wishMatches({ ...wish, status:'CLOSED' }, book, '2026-12-18')).toBe(false);
    for (const patch of [{ ownerId:'reader' }, { campusId:'other' }, { availableUntil:'2026-12-17' }, { status:'RESERVED' }]) expect(wishMatches(wish, { ...book, ...patch }, '2026-12-18')).toBe(false);
  });
  it('writes a deterministic notification once and does not reset read state on retries', async () => {
    const duplicate = Object.assign(new Error(), { name:'ConditionalCheckFailedException' }); const db = fakeDb({}, duplicate);
    await recordMatch(db, config, wish, book); await recordMatch(db, config, wish, book);
    expect(db.send.mock.calls[0][0].input.TransactItems[1].Put.Item.notificationId).toBe(db.send.mock.calls[1][0].input.TransactItems[1].Put.Item.notificationId);
    expect(db.send.mock.calls[0][0].input.TransactItems[1].Put.ConditionExpression).toBe('attribute_not_exists(notificationId)');
    expect(db.send.mock.calls[0][0].input.TransactItems[1].Put.Item.readAt).toBeUndefined();
  });
  it('propagates write errors so the stream retries', async () => {
    await expect(recordMatch(fakeDb(new Error('throttled')), config, wish, book)).rejects.toThrow('throttled');
  });
  it('atomically skips a wish that closes during matching and retries capacity failures', async () => {
    const closed = Object.assign(new Error(), { name:'TransactionCanceledException', CancellationReasons:[{Code:'ConditionalCheckFailed'},{Code:'None'}] });
    const db = fakeDb(closed); await recordMatch(db, config, wish, book);
    expect(db.send.mock.calls[0][0].input.TransactItems[0].ConditionCheck).toMatchObject({ConditionExpression:'#status = :open AND userId = :user AND campusId = :campus'});
    const throttled = Object.assign(new Error('capacity'), { name:'TransactionCanceledException', CancellationReasons:[{Code:'ProvisionedThroughputExceeded'},{Code:'None'}] });
    await expect(recordMatch(fakeDb(throttled), config, wish, book)).rejects.toThrow('capacity');
  });
  it('paginates title queries on both matching paths', async () => {
    const db = fakeDb({ Items:[book], LastEvaluatedKey:{ copyId:'next' } }, {}, { Items:[] });
    await matchWish(db, config, wish); expect(db.send).toHaveBeenCalledTimes(3);
    expect(db.send.mock.calls[2][0].input.ExclusiveStartKey).toEqual({ copyId:'next' });
    const worker = fakeDb({ Items:[wish] }, {}); await matchBook(worker, config, book); expect(worker.send).toHaveBeenCalledTimes(2);
  });
  it('keeps saved wishes usable while an added title index is still backfilling', async () => {
    const pending = Object.assign(new Error('Cannot read from backfilling global secondary index: titleKey-createdAt'), {name:'ValidationException'});
    await expect(matchWish(fakeDb(pending), config, wish)).resolves.toBeUndefined();
    await expect(matchWish(fakeDb(new Error('unavailable')), config, wish)).rejects.toThrow('unavailable');
  });
});
describe('wishlist authorization and state', () => {
  it('requires a campus profile and meaningful strict input', async () => {
    await expect(handleWishes(event('POST /wishes'), {title:'!!!'}, 'reader', fakeDb(), config)).rejects.toThrow();
    await expect(handleWishes(event('POST /wishes'), {title:'Book',userId:'victim'}, 'reader', fakeDb(), config)).rejects.toThrow();
    await expect(handleWishes(event('POST /wishes'), {title:'Book'}, 'reader', fakeDb({}), config)).rejects.toMatchObject({statusCode:409});
  });
  it('binds the wish owner and title key to authenticated data', async () => {
    const db = fakeDb({Item:{displayName:'Reader',campusId:'campus',location}},{},{},{Items:[]});
    const result = await handleWishes(event('POST /wishes'), {title:'The Snow Queen',note:'Please'}, 'reader', db, config);
    expect(result?.statusCode).toBe(201);
    expect(db.send.mock.calls[2][0].input.Item).toMatchObject({userId:'reader',campusId:'campus',titleKey:bookTitleKey('campus','The Snow Queen')});
  });
  it('does not duplicate an existing wish on replay', async () => {
    const db = fakeDb({Item:{campusId:'campus',location}},{Item:wish},{Items:[]});
    const result = await handleWishes(event('POST /wishes'), {title:wish.title,author:wish.author}, 'reader', db, config);
    expect(result?.statusCode).toBe(200); expect(db.send).toHaveBeenCalledTimes(3);
  });
  it('hides other users wishes and notifications from state changes', async () => {
    for (const route of ['POST /wishes/{wishId}/close','POST /wishes/{wishId}/reopen','POST /notifications/{notificationId}/read']) {
      const db = fakeDb({Item:{...wish,userId:'other'}});
      await expect(handleWishes(event(route,{wishId:'wish',notificationId:'notification'}),{},'reader',db,config)).rejects.toMatchObject({statusCode:404}); expect(db.send).toHaveBeenCalledTimes(1);
    }
  });
  it('guards ownership on close and read writes, preserving first read time', async () => {
    const db = fakeDb({Item:wish},{}); await handleWishes(event('POST /wishes/{wishId}/close',{wishId:'wish'}),{},'reader',db,config);
    expect(db.send.mock.calls[1][0].input.ConditionExpression).toBe('userId = :user AND campusId = :campus');
    const inbox = fakeDb({Item:{userId:'reader',campusId:'campus'}},{}); await handleWishes(event('POST /notifications/{notificationId}/read',{notificationId:'id'}),{},'reader',inbox,config);
    expect(inbox.send.mock.calls[1][0].input.UpdateExpression).toContain('if_not_exists');
  });
  it('rejects foreign and malformed cursors', async () => {
    const cursor = Buffer.from(JSON.stringify({wishId:'wish',userId:'victim',createdAt:'now'})).toString('base64url');
    await expect(handleWishes(event('GET /me/wishes',{}, {cursor}),{},'reader',fakeDb(),config)).rejects.toMatchObject({statusCode:400});
  });
  it('checks live copy and wish state before presenting notifications', async () => {
    const db = fakeDb({Items:[{notificationId:'id',copyId:'copy',wishId:'wish',userId:'reader',campusId:'campus'}]}, {Responses:{books:[{...book,status:'BORROWED'}],wishes:[{...wish,status:'CLOSED'}]}});
    const result = await handleWishes(event('GET /me/notifications'),{},'reader',db,config);
    expect(result?.data).toMatchObject({notifications:[{available:false,wishOpen:false}]});
  });
});
