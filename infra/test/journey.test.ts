import { describe, it, expect, vi } from 'vitest';
import { handleJourney, journeyNoteSchema, publicJourneyEntry } from '../functions/journey.js';
import { ensureJourneyRecord, journeyRecord } from '../functions/journey-record.js';
import { handleHandover } from '../functions/pickup.js';
import type { Loan } from '../../shared/loan-rules.js';
const config={books:'books',loans:'loans',journey:'journey',campusId:'campus'};
const loan:Loan={loanId:'loan',copyId:'copy',campusId:'campus',borrowerId:'reader',ownerId:'owner',borrowerName:'Reader Name',ownerName:'Owner',titleSnapshot:'Winter book',pickupLocation:'PRIVATE PICKUP',pickupDate:'2026-12-18',dueDate:'2026-12-25',createdAt:'2026-12-18T10:00:00Z',status:'RETURNED',returnedAt:'2026-12-18T12:00:00Z'};
const event=(routeKey:string,pathParameters={},queryStringParameters={})=>({routeKey,pathParameters,queryStringParameters}) as any;
const dbFor=(...results:any[])=>({send:vi.fn().mockImplementation(async()=>{const result=results.shift();if(result instanceof Error)throw result;return result??{};})}) as any;
const noteEvent=()=>event('POST /loans/{loanId}/journey-note',{loanId:'loan'});
describe('book journey privacy and history',()=>{
  it('whitelists public fields and hides all loan, pickup and identity metadata by default',()=>{
    const row={...journeyRecord(loan,loan.returnedAt!),pickupPlan:{location:'SECRET'},pickupCodeHash:'HASH',noteAuthorName:'Reader Name',note:{text:'Lovely read',shareName:false,updatedAt:'now'}};
    const result=publicJourneyEntry(row);
    expect(result).toEqual({entryId:row.entryId,returnedAt:loan.returnedAt,note:{text:'Lovely read',updatedAt:'now'}});
    for(const field of ['loanId','borrowerId','ownerId','campusId','pickupLocation','pickupPlan','pickupCodeHash','noteAuthorName'])expect(result).not.toHaveProperty(field);
    expect(row.entryId).not.toContain(loan.loanId);
  });
  it('publishes a name only with an explicit stored consent flag',()=>{
    expect(publicJourneyEntry({entryId:'entry',returnedAt:'now',note:{text:'Read this!',shareName:true,updatedAt:'now'},noteAuthorName:'Reader'})).toMatchObject({note:{readerName:'Reader'}});
    expect(publicJourneyEntry({entryId:'entry',returnedAt:'now',note:{text:'',shareName:true},noteAuthorName:'Reader'})).not.toHaveProperty('note');
  });
  it('atomically records one completed exchange along with return and copy release',async()=>{
    const db=dbFor({});await handleHandover('return',{...loan,status:'BORROWED'}, {},'owner',db,config);
    const writes=db.send.mock.calls[0][0].input.TransactItems;
    expect(writes).toHaveLength(3);expect(writes[2].Put.TableName).toBe('journey');expect(writes[2].Put.Item).toMatchObject({copyId:'copy',borrowerId:'reader',noteVersion:0});
    expect(writes[2].Put.ConditionExpression).toContain('attribute_not_exists(entryId)');expect(writes[1].Update.ConditionExpression).toContain('activeLoanId = :loan');
  });
  it('return replay never touches another reservation and cannot overwrite a published note',async()=>{
    const duplicate=Object.assign(new Error(),{name:'ConditionalCheckFailedException'});const db=dbFor(duplicate);
    await handleHandover('return',loan,{},'owner',db,config);expect(db.send).toHaveBeenCalledTimes(1);expect(db.send.mock.calls[0][0].input.ConditionExpression).toContain('attribute_not_exists(entryId)');
  });
  it('requires a same-campus copy and rejects a foreign-copy page cursor',async()=>{
    await expect(handleJourney(event('GET /books/{copyId}/journey',{copyId:'copy'}),{},'reader',dbFor({Item:{campusId:'other'}}),config)).rejects.toMatchObject({statusCode:404});
    const cursor=Buffer.from(JSON.stringify({copyId:'other-copy',entryId:'entry'})).toString('base64url');
    await expect(handleJourney(event('GET /books/{copyId}/journey',{copyId:'copy'},{cursor}),{},'reader',dbFor({Item:{campusId:'campus'}}),config)).rejects.toMatchObject({statusCode:400});
  });
  it('returns paginated completed records through a privacy projection',async()=>{
    const db=dbFor({Item:{campusId:'campus'}},{Items:[journeyRecord(loan,loan.returnedAt!)],LastEvaluatedKey:{copyId:'copy',entryId:'entry'}});
    const result=await handleJourney(event('GET /books/{copyId}/journey',{copyId:'copy'}),{},'campus-reader',db,config);
    expect(result?.data).toMatchObject({entries:[{returnedAt:loan.returnedAt}],nextCursor:expect.any(String)});
    expect(JSON.stringify(result?.data)).not.toContain('PRIVATE PICKUP');expect(JSON.stringify(result?.data)).not.toContain('Reader Name');
    expect(db.send.mock.calls[1][0].input).toMatchObject({ConsistentRead:true,ScanIndexForward:false,Limit:12});
  });
});
describe('reader-note authorization and concurrency',()=>{
  it('validates length, version and name injection while defaulting to anonymous',()=>{
    expect(journeyNoteSchema.parse({text:' Hello ',expectedVersion:0})).toEqual({text:'Hello',shareName:false,expectedVersion:0});
    for(const input of [{text:'x'.repeat(501),expectedVersion:0},{text:'Hi',expectedVersion:-1},{text:'Hi',expectedVersion:0,readerName:'Victim'}])expect(journeyNoteSchema.safeParse(input).success).toBe(false);
  });
  it('allows only the actual borrower, after an owner-confirmed return',async()=>{
    await expect(handleJourney(noteEvent(),{text:'Hi',expectedVersion:0},'stranger',dbFor({Item:loan}),config)).rejects.toMatchObject({statusCode:404});
    await expect(handleJourney(noteEvent(),{text:'Hi',expectedVersion:0},'owner',dbFor({Item:loan}),config)).rejects.toMatchObject({statusCode:403});
    for(const status of ['REQUESTED','APPROVED','BORROWED','CANCELLED','DECLINED'])await expect(handleJourney(noteEvent(),{text:'Hi',expectedVersion:0},'reader',dbFor({Item:{...loan,status}}),config)).rejects.toMatchObject({statusCode:409});
  });
  it('rejects stale edits before writing',async()=>{
    const db=dbFor({Item:{...loan,journeyNoteVersion:2,journeyNote:{text:'Latest',shareName:false,updatedAt:'now'}}});
    await expect(handleJourney(noteEvent(),{text:'Stale edit',expectedVersion:1},'reader',db,config)).rejects.toMatchObject({statusCode:409});expect(db.send).toHaveBeenCalledTimes(1);
  });
  it('saves anonymous notes and the private loan state in one guarded transaction',async()=>{
    const db=dbFor({Item:loan},{},{});const result=await handleJourney(noteEvent(),{text:'A winter favourite',expectedVersion:0},'reader',db,config);
    expect(result?.data).toMatchObject({loan:{journeyNoteVersion:1,journeyNote:{text:'A winter favourite',shareName:false}}});
    const writes=db.send.mock.calls[2][0].input.TransactItems;
    expect(writes[0].Update.ConditionExpression).toContain('borrowerId = :user');expect(writes[1].Update.ConditionExpression).toContain('noteVersion = :version');expect(writes[1].Update.UpdateExpression).toContain('REMOVE noteAuthorName');
  });
  it('derives an opted-in name from the loan and withdraws names with the note',async()=>{
    const db=dbFor({Item:loan},{},{});await handleJourney(noteEvent(),{text:'Share this',shareName:true,expectedVersion:0},'reader',db,config);
    expect(db.send.mock.calls[2][0].input.TransactItems[1].Update.ExpressionAttributeValues[':name']).toBe('Reader Name');
    const existing={...loan,journeyNoteVersion:1,journeyNote:{text:'Share this',shareName:true,updatedAt:'now'}};
    const remove=dbFor({Item:existing},{},{});await handleJourney(noteEvent(),{text:'',shareName:true,expectedVersion:1},'reader',remove,config);
    expect(remove.send.mock.calls[2][0].input.TransactItems[1].Update.ExpressionAttributeValues[':note']).toMatchObject({text:'',shareName:false});expect(remove.send.mock.calls[2][0].input.TransactItems[1].Update.UpdateExpression).toContain('REMOVE noteAuthorName');
  });
  it('replays identical saves without creating new events or resetting versions',async()=>{
    const db=dbFor({Item:{...loan,journeyNote:{text:'Same',shareName:false,updatedAt:'now'},journeyNoteVersion:1}});
    await handleJourney(noteEvent(),{text:'Same',shareName:false,expectedVersion:0},'reader',db,config);expect(db.send).toHaveBeenCalledTimes(1);
  });
  it('can repair historical entries without overwriting an existing reader note',async()=>{
    const duplicate=Object.assign(new Error(),{name:'ConditionalCheckFailedException'});const db=dbFor(duplicate);
    await ensureJourneyRecord(db,'journey',loan);expect(db.send.mock.calls[0][0].input.ConditionExpression).toContain('attribute_not_exists(entryId)');
    await expect(ensureJourneyRecord(dbFor(new Error('throttled')),'journey',loan)).rejects.toThrow('throttled');
  });
});
