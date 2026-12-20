// Creates one genuine completed exchange on an existing labeled showcase copy.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';
const stack=JSON.parse(await readFile(new URL('../cdk-outputs.json',import.meta.url),'utf8')).WinterShelf;
const demo=JSON.parse(await readFile(new URL('../.env.demo',import.meta.url),'utf8'));assert.equal(demo.pool,stack.UserPoolId);
const path=new URL('../artifacts/demo-journey.json',import.meta.url);let state;
try{state=JSON.parse(await readFile(path,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
const copyId=demo.books.find(book=>book.index===1).copyId;
if(!state){state={copyId,loanId:randomUUID(),createdAt:new Date().toISOString()};await writeFile(path,JSON.stringify(state,null,2));}
assert.equal(state.copyId,copyId);
Amplify.configure({Auth:{Cognito:{userPoolId:stack.UserPoolId,userPoolClientId:stack.UserPoolClientId}}});const tokens={};
async function call(path,role,body,allowed=[200,201]){const response=await fetch(`${stack.ApiUrl}${path}`,{method:body===undefined?'GET':'POST',headers:{Authorization:`Bearer ${tokens[role]}`,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const data=await response.json();assert.ok(allowed.includes(response.status),`${path}: ${response.status} ${data.message??''}`);return{status:response.status,...data};}
try{
  for(const account of demo.accounts){await signOut();assert.ok((await signIn({username:account.email,password:account.password})).isSignedIn);tokens[account.role]=(await fetchAuthSession()).tokens.accessToken.toString();}
  const copy=(await call(`/books/${copyId}`,'owner')).book;
  assert.equal(copy.title,'A Christmas Carol');assert.match(copy.condition,/Hackathon demo copy/);
  const ownerId=JSON.parse(Buffer.from(tokens.owner.split('.')[1],'base64url').toString()).sub;assert.equal(copy.ownerId,ownerId);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  let result=await call(`/loans/${state.loanId}`,'borrower',undefined,[200,404]);let loan=result.loan;
  if(!loan){assert.equal(copy.status,'AVAILABLE','Showcase copy is already in use.');loan=(await call('/loans','borrower',{loanId:state.loanId,copyId,pickupDate:today,dueDate:copy.availableUntil})).loan;}
  assert.equal(loan.copyId,copyId);
  if(loan.status==='REQUESTED')loan=(await call(`/loans/${loan.loanId}/approve`,'owner',{})).loan;
  if(loan.status==='APPROVED'){assert.ok(!loan.pickupPlan,'A reader is arranging this copy; do not change their plan.');const issued=await call(`/loans/${loan.loanId}/pickup-code`,'borrower',{});loan=(await call(`/loans/${loan.loanId}/pickup`,'owner',{code:issued.code})).loan;}
  if(loan.status==='BORROWED')loan=(await call(`/loans/${loan.loanId}/return`,'owner',{})).loan;
  assert.equal(loan.status,'RETURNED');
  if(!loan.journeyNote?.text)loan=(await call(`/loans/${loan.loanId}/journey-note`,'borrower',{text:'Demo reader note: A small story for a long winter evening. Pass it on when you’re done.',shareName:false,expectedVersion:loan.journeyNoteVersion??0})).loan;
  const journey=await call(`/books/${copyId}/journey`,'owner');assert.ok(journey.entries.some(entry=>entry.note?.text===loan.journeyNote.text));
  state.readyAt=new Date().toISOString();await writeFile(path,JSON.stringify(state,null,2));console.log('A Christmas Carol now has a genuine completed showcase exchange and an anonymous demo reader note.');
}finally{await signOut();}
