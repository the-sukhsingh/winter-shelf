import { cleanupLoanAlerts } from './cleanup-loan-alerts.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, QueryCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';
const stack=JSON.parse(await readFile(new URL('../cdk-outputs.json',import.meta.url),'utf8')).WinterShelf;
const demo=JSON.parse(await readFile(new URL('../.env.demo',import.meta.url),'utf8'));assert.equal(demo.pool,stack.UserPoolId);
const resources=JSON.parse(execFileSync('aws',['cloudformation','list-stack-resources','--stack-name','WinterShelf','--region',stack.Region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true})).StackResourceSummaries;
const table=prefix=>resources.find(row=>row.ResourceType==='AWS::DynamoDB::Table'&&row.LogicalResourceId.startsWith(prefix)).PhysicalResourceId;
const tables={books:table('BookCopies'),loans:table('Loans'),journey:table('BookJourney')};
const db=DynamoDBDocumentClient.from(new DynamoDBClient({region:stack.Region}));const tokens={},copies=[],loanIds=[],passed=[],cleanupErrors=[];
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());const due=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
Amplify.configure({Auth:{Cognito:{userPoolId:stack.UserPoolId,userPoolClientId:stack.UserPoolClientId}}});
async function raw(path,role,body){const response=await fetch(`${stack.ApiUrl}${path}`,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Origin:stack.WebsiteUrl,...(role?{Authorization:`Bearer ${tokens[role]}`}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});return{status:response.status,data:await response.json()};}
async function call(path,role,body,status=200){const result=await raw(path,role,body);assert.equal(result.status,status,`${path}: ${result.status} ${result.data.message??''}`);return result.data;}
const pass=name=>{passed.push(name);console.log(`PASS ${name}`);};
async function newCopy(){const copyId=randomUUID();copies.push(copyId);await call('/books','owner',{copyId,title:`Journey verification ${copyId}`,author:'Winter Shelf verification',category:'Other',condition:'Temporary test copy, no physical offer.',pickupLocation:'PRIVATE PICKUP LOCATION',availableFrom:today,availableUntil:due},201);return copyId;}
async function borrow(copyId){const loanId=randomUUID();loanIds.push(loanId);await call('/loans','borrower',{loanId,copyId,pickupDate:today,dueDate:due},201);await call(`/loans/${loanId}/approve`,'owner',{});const code=await call(`/loans/${loanId}/pickup-code`,'borrower',{});await call(`/loans/${loanId}/pickup`,'owner',{code:code.code});return loanId;}
const history=async copyId=>(await call(`/books/${copyId}/journey`,'owner')).entries;
try{
  for(const account of demo.accounts){await signOut();assert.ok((await signIn({username:account.email,password:account.password})).isSignedIn);tokens[account.role]=(await fetchAuthSession()).tokens.accessToken.toString();}
  const copyId=await newCopy(),secondCopy=await newCopy();
  await call(`/books/${copyId}/journey`,undefined,undefined,401);assert.equal((await history(copyId)).length,0);pass('Journey requires authentication and starts empty for a new copy');
  const first=await borrow(copyId);await call(`/loans/${first}/journey-note`,'borrower',{text:'Too early',expectedVersion:0},409);assert.equal((await history(copyId)).length,0);pass('Active borrowing is private and cannot receive a post-return reader note');
  await call(`/loans/${first}/return`,'owner',{});await call(`/loans/${first}/return`,'owner',{});assert.equal((await history(copyId)).length,1);pass('Confirmed return creates exactly one completed entry, including on replay');
  await call(`/loans/${first}/journey-note`,'owner',{text:'Not my note',expectedVersion:0},403);
  await call(`/loans/${first}/journey-note`,'borrower',{text:'x'.repeat(501),expectedVersion:0},400);
  await call(`/loans/${first}/journey-note`,'borrower',{text:'Forged',readerName:'Victim',expectedVersion:0},400);pass('Only the actual borrower can publish a validated note');
  const saved=(await call(`/loans/${first}/journey-note`,'borrower',{text:'A quiet winter adventure.',expectedVersion:0})).loan;assert.equal(saved.journeyNoteVersion,1);
  let entries=await history(copyId);assert.equal(entries[0].note.text,'A quiet winter adventure.');assert.equal(entries[0].note.readerName,undefined);
  const serialized=JSON.stringify(entries);for(const secret of ['borrowerId','ownerId','loanId','pickupLocation','pickupPlan','PRIVATE PICKUP LOCATION','pickupCode'])assert.ok(!serialized.includes(secret));pass('Anonymous notes and public history omit private identities, loan IDs and pickup data');
  assert.equal((await call(`/loans/${first}/journey-note`,'borrower',{text:'A quiet winter adventure.',shareName:false,expectedVersion:0})).loan.journeyNoteVersion,1);
  const named=(await call(`/loans/${first}/journey-note`,'borrower',{text:'A lovely story to pass along.',shareName:true,expectedVersion:1})).loan;
  entries=await history(copyId);assert.equal(entries.length,1);assert.equal(entries[0].note.readerName,named.borrowerName);pass('Editing preserves one exchange and publishes a name only with explicit opt-in');
  await call(`/loans/${first}/journey-note`,'borrower',{text:'Stale replacement',shareName:false,expectedVersion:1},409);
  const races=await Promise.all(['First edit','Second edit'].map(text=>raw(`/loans/${first}/journey-note`,'borrower',{text,shareName:false,expectedVersion:2})));assert.deepEqual(races.map(result=>result.status).sort(),[200,409]);pass('Concurrent note edits have one winner; stale versions cannot overwrite newer notes');
  await call(`/loans/${first}/journey-note`,'borrower',{text:'',shareName:false,expectedVersion:3});entries=await history(copyId);assert.equal(entries.length,1);assert.equal(entries[0].note,undefined);pass('Removing a note withdraws its text and name while keeping the completed exchange');
  const next=await borrow(copyId);await call(`/loans/${first}/journey-note`,'borrower',{text:'The journey continues.',expectedVersion:4});assert.equal((await call(`/books/${copyId}`,'owner')).book.status,'BORROWED');assert.equal((await history(copyId)).length,1);pass('Editing an earlier reader note cannot release or alter a later borrowing');await call(`/loans/${next}/return`,'owner',{});await call(`/loans/${next}/journey-note`,'borrower',{text:'A second chapter for this physical copy.',expectedVersion:0});entries=await history(copyId);assert.equal(entries.length,2);assert.equal(new Set(entries.map(item=>item.entryId)).size,2);assert.equal((await history(secondCopy)).length,0);pass('A second complete borrowing cycle adds history only to the same physical copy');
  // Controlled pagination fixtures are isolated from the two genuine API cycles.
  for(let index=0;index<13;index++){const at=new Date(Date.UTC(2025,0,index+1)).toISOString();await db.send(new PutCommand({TableName:tables.journey,Item:{copyId:secondCopy,entryId:`${at}#pagination-${index}`,campusId:'campus-001',returnedAt:at,noteVersion:0,borrowerId:'PRIVATE FIXTURE ID',loanId:'PRIVATE FIXTURE LOAN'}}));}
  const page=await call(`/books/${secondCopy}/journey`,'borrower');assert.equal(page.entries.length,12);assert.ok(page.nextCursor);assert.ok(!JSON.stringify(page.entries).includes('PRIVATE FIXTURE'));
  const tail=await call(`/books/${secondCopy}/journey?cursor=${encodeURIComponent(page.nextCursor)}`,'borrower');assert.equal(tail.entries.length,1);assert.ok(page.entries[0].returnedAt>tail.entries[0].returnedAt);
  await call(`/books/${copyId}/journey?cursor=${encodeURIComponent(page.nextCursor)}`,'borrower',undefined,400);pass('Journey pagination is chronological, private and scoped to its physical copy');
}finally{
  for(const copyId of copies){try{let cursor;do{const page=await db.send(new QueryCommand({TableName:tables.journey,KeyConditionExpression:'copyId = :copy',ExpressionAttributeValues:{':copy':copyId},ConsistentRead:true,ExclusiveStartKey:cursor}));for(const item of page.Items??[])await db.send(new DeleteCommand({TableName:tables.journey,Key:{copyId,entryId:item.entryId}}));cursor=page.LastEvaluatedKey;}while(cursor);await db.send(new DeleteCommand({TableName:tables.books,Key:{copyId}}));}catch{cleanupErrors.push('copy journey');}}
  for(const loanId of loanIds){try{await db.send(new DeleteCommand({TableName:tables.loans,Key:{loanId}}));}catch{cleanupErrors.push('loan');}}
  try { await cleanupLoanAlerts(stack, loanIds); } catch { cleanupErrors.push('alerts and schedules'); }
  await signOut();await writeFile(new URL('../artifacts/journey-verification.json',import.meta.url),JSON.stringify({checkedAt:new Date().toISOString(),passed,cleanupComplete:!cleanupErrors.length,cleanupErrors},null,2));
  if(cleanupErrors.length)throw new Error('Journey fixture cleanup needs attention.');console.log('Temporary journey copies, notes, completed entries and loans removed; demo accounts retained.');
}
