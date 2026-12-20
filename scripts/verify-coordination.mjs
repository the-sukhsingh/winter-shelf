import { cleanupLoanAlerts } from './cleanup-loan-alerts.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';
const stack=JSON.parse(await readFile(new URL('../cdk-outputs.json',import.meta.url),'utf8')).WinterShelf;
const demo=JSON.parse(await readFile(new URL('../.env.demo',import.meta.url),'utf8')); assert.equal(demo.pool,stack.UserPoolId);
const aws=args=>{try{return JSON.parse(execFileSync('aws',[...args,'--region',stack.Region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_CLI_OUTPUT_ENCODING:'UTF-8'}}).trim()||'{}');}catch{throw new Error(`Coordination AWS operation failed: ${args[0]} ${args[1]}`);}};
const resources=aws(['cloudformation','list-stack-resources','--stack-name','WinterShelf']).StackResourceSummaries;
const table=prefix=>resources.find(row=>row.ResourceType==='AWS::DynamoDB::Table'&&row.LogicalResourceId.startsWith(prefix)).PhysicalResourceId;
const books=table('BookCopies'),loans=table('Loans'); const tokens={}; const loanIds=[],copyIds=[],passed=[],cleanupErrors=[];
Amplify.configure({Auth:{Cognito:{userPoolId:stack.UserPoolId,userPoolClientId:stack.UserPoolClientId}}});
const campusDate=date=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
const today=campusDate(new Date()),due=campusDate(new Date(Date.now()+7*86400000));
const meeting=(minutes=30)=>new Date(Date.now()+minutes*60000).toISOString();
async function raw(path,role,body,method=body===undefined?'GET':'POST'){
  const response=await fetch(`${stack.ApiUrl}${path}`,{method,headers:{'Content-Type':'application/json',Origin:stack.WebsiteUrl,...(role?{Authorization:`Bearer ${tokens[role]}`}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  return {status:response.status,data:await response.json()};
}
async function call(path,role,body,expected=200){const result=await raw(path,role,body);assert.equal(result.status,expected,`${path}: ${result.status} ${result.data.message??''}`);return result.data;}
const pass=name=>{passed.push(name);console.log(`PASS ${name}`);};
const detail=async id=>(await call(`/loans/${id}`,'borrower')).loan;
async function reservation(){
  const copyId=randomUUID(),loanId=randomUUID();copyIds.push(copyId);loanIds.push(loanId);
  await call('/books','owner',{copyId,title:`Pickup verification ${copyId}`,author:'Winter Shelf verification',category:'Other',condition:'Temporary test copy, no physical offer.',pickupLocation:'Demo campus library',availableFrom:today,availableUntil:due},201);
  await call('/loans','borrower',{loanId,copyId,pickupDate:today,dueDate:due},201);await call(`/loans/${loanId}/approve`,'owner',{});return detail(loanId);
}
async function propose(loan,role='borrower',patch={}){return (await call(`/loans/${loan.loanId}/pickup-proposal`,role,{proposalId:randomUUID(),expectedVersion:loan.pickupPlanVersion??0,at:meeting(),location:'Demo campus library front desk',note:'Verification meeting',...patch})).loan;}
async function agree(loan,role='owner'){return (await call(`/loans/${loan.loanId}/pickup-agreement`,role,{proposalId:loan.pickupPlan.proposalId,expectedVersion:loan.pickupPlanVersion})).loan;}
async function cleanupReservation(loan){if(loan.status==='BORROWED')await call(`/loans/${loan.loanId}/return`,'owner',{});else if(loan.status==='APPROVED')await call(`/loans/${loan.loanId}/cancel`,'borrower',{});}
try{
  for(const account of demo.accounts){await signOut();assert.ok((await signIn({username:account.email,password:account.password})).isSignedIn);tokens[account.role]=(await fetchAuthSession()).tokens.accessToken.toString();}
  const original=await reservation();
  await call(`/loans/${original.loanId}/pickup-proposal`,undefined,{},401);pass('Pickup coordination routes require authentication');
  for(const patch of [{at:new Date(Date.now()-60000).toISOString()},{at:new Date(Date.now()+10*86400000).toISOString()},{at:`${today}T18:00:00`},{location:'x'}])await call(`/loans/${original.loanId}/pickup-proposal`,'borrower',{proposalId:randomUUID(),expectedVersion:0,at:meeting(),location:'Library entrance',...patch},400);
  pass('Past, out-of-window, timezone-free and invalid-location proposals are rejected');
  const proposed=await propose(original);
  assert.equal(proposed.pickupPlan.state,'PROPOSED');assert.equal(proposed.pickupPlanVersion,1);
  const replay=await call(`/loans/${proposed.loanId}/pickup-proposal`,'borrower',{proposalId:proposed.pickupPlan.proposalId,expectedVersion:0,at:proposed.pickupPlan.at,location:proposed.pickupPlan.location,note:proposed.pickupPlan.note});assert.equal(replay.loan.pickupPlanVersion,1);
  await call(`/loans/${proposed.loanId}/pickup-agreement`,'borrower',{proposalId:proposed.pickupPlan.proposalId,expectedVersion:1},403);
  await call(`/loans/${proposed.loanId}/pickup-code`,'borrower',{},409);pass('Borrower proposals persist, replay safely and require the other party to accept');
  const counter=await propose(proposed,'owner',{location:'Demo library west entrance'});
  await call(`/loans/${counter.loanId}/pickup-agreement`,'owner',{proposalId:proposed.pickupPlan.proposalId,expectedVersion:1},409);
  let confirmed=await agree(counter,'borrower');assert.equal(confirmed.pickupPlanVersion,3);assert.equal(confirmed.pickupPlan.location,'Demo library west entrance');
  assert.equal((await call(`/loans/${counter.loanId}/pickup-agreement`,'borrower',{proposalId:counter.pickupPlan.proposalId,expectedVersion:2})).loan.pickupPlanVersion,3);pass('Owner counter-proposals supersede stale proposals; borrower confirmation is idempotent');
  assert.equal(campusDate(new Date(confirmed.pickupPlan.at)),today,'Run same-day handover test before the final half-hour of campus day.');
  const firstCode=await call(`/loans/${confirmed.loanId}/pickup-code`,'borrower',{});
  const changed=await propose(confirmed,'owner',{location:'Demo library east entrance'});
  assert.equal(changed.pickupCodeExpiresAt,undefined);
  await call(`/loans/${changed.loanId}/pickup`,'owner',{code:firstCode.code},409);
  confirmed=await agree(changed,'borrower');
  await call(`/loans/${changed.loanId}/pickup`,'owner',{code:firstCode.code},409);pass('Rescheduling invalidates issued pickup codes until the new plan is confirmed');
  const newCode=await call(`/loans/${confirmed.loanId}/pickup-code`,'borrower',{});
  const picked=(await call(`/loans/${confirmed.loanId}/pickup`,'owner',{code:newCode.code})).loan;assert.equal(picked.status,'BORROWED');assert.equal(picked.pickupPlan.location,'Demo library east entrance');
  await call(`/loans/${picked.loanId}/pickup-proposal`,'borrower',{proposalId:randomUUID(),expectedVersion:5,at:meeting(),location:'Library'},409);
  const returned=(await call(`/loans/${picked.loanId}/return`,'owner',{})).loan;assert.equal(returned.status,'RETURNED');assert.equal(returned.pickupPlan.state,'CONFIRMED');
  assert.equal((await call(`/books/${picked.copyId}`,'borrower')).book.status,'AVAILABLE');pass('Confirmed arrangements survive pickup and return; borrowed loans cannot be rescheduled');
  const race=await reservation();
  const competing=await Promise.all(['borrower','owner'].map(role=>raw(`/loans/${race.loanId}/pickup-proposal`,role,{proposalId:randomUUID(),expectedVersion:0,at:meeting(),location:`Demo ${role} pickup spot`})));
  assert.deepEqual(competing.map(result=>result.status).sort(),[200,409]);const winner=await detail(race.loanId);assert.equal(winner.pickupPlanVersion,1);await cleanupReservation(winner);pass('Concurrent proposals have one winner and preserve the matching reservation');
  const pickupRace=await reservation();const pending=await propose(pickupRace);const arranged=await agree(pending);const issued=await call(`/loans/${arranged.loanId}/pickup-code`,'borrower',{});
  const results=await Promise.all([raw(`/loans/${arranged.loanId}/pickup`,'owner',{code:issued.code}),raw(`/loans/${arranged.loanId}/pickup-proposal`,'owner',{proposalId:randomUUID(),expectedVersion:arranged.pickupPlanVersion,at:meeting(),location:'Alternative library entrance'})]);
  assert.deepEqual(results.map(result=>result.status).sort(),[200,409]);const afterRace=await detail(arranged.loanId);const raceCopy=(await call(`/books/${arranged.copyId}`,'owner')).book;
  assert.equal(raceCopy.status,afterRace.status==='BORROWED'?'BORROWED':'RESERVED');if(afterRace.status==='APPROVED')assert.equal(afterRace.pickupPlan.state,'PROPOSED');await cleanupReservation(afterRace);pass('Pickup racing a reschedule has one winner and consistent loan/copy state');
  const future=await reservation();const tomorrow=await propose(future,'owner',{at:new Date(Date.now()+86400000).toISOString()});const later=await agree(tomorrow,'borrower');await call(`/loans/${later.loanId}/pickup-code`,'borrower',{},409);await cleanupReservation(later);pass('Confirmed future-day appointments do not permit pickup codes early');
}finally{
  const remove=(table,key,value)=>{try{aws(['dynamodb','delete-item','--table-name',table,'--key',JSON.stringify({[key]:{S:value}})]);}catch{cleanupErrors.push(key);}};
  for(const id of loanIds)remove(loans,'loanId',id);for(const id of copyIds)remove(books,'copyId',id);await signOut();
  try { await cleanupLoanAlerts(stack, loanIds); } catch { cleanupErrors.push('alerts and schedules'); }
  await writeFile(new URL('../artifacts/coordination-verification.json',import.meta.url),JSON.stringify({checkedAt:new Date().toISOString(),passed,cleanupComplete:!cleanupErrors.length,cleanupErrors},null,2));
  if(cleanupErrors.length)throw new Error('Coordination fixture cleanup needs attention.');console.log('Temporary coordination copies and loans removed; demo accounts retained.');
}
