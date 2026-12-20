// The browser stays signed in as the demo borrower; this helper uses the
// existing demo owner's normal authenticated API for counterpart actions.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';
const [mode,code]=process.argv.slice(2);
assert.ok(['setup','approve','counter','pickup','return','cleanup'].includes(mode),'Unknown browser fixture action.');
const stack=JSON.parse(await readFile(new URL('../cdk-outputs.json',import.meta.url),'utf8')).WinterShelf;
const demo=JSON.parse(await readFile(new URL('../.env.demo',import.meta.url),'utf8'));assert.equal(demo.pool,stack.UserPoolId);
const statePath=new URL('../artifacts/browser-coordination.json',import.meta.url);
const save=state=>writeFile(statePath,JSON.stringify(state,null,2));
const aws=args=>{try{return JSON.parse(execFileSync('aws',[...args,'--region',stack.Region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_CLI_OUTPUT_ENCODING:'UTF-8'}}).trim()||'{}');}catch{throw new Error(`Browser fixture AWS operation failed: ${args[0]} ${args[1]}`);}};
let state;
if(mode==='setup'){
  try{const previous=JSON.parse(await readFile(statePath,'utf8'));assert.ok(previous.cleanedAt,'Clean up previous pickup fixture first.');}catch(error){if(error.code!=='ENOENT')throw error;}
  state={copyId:randomUUID(),loanId:null,createdAt:new Date().toISOString(),cleanedAt:null};await save(state);
}else{state=JSON.parse(await readFile(statePath,'utf8'));assert.ok(!state.cleanedAt,'Fixture is already cleaned.');}
if(mode==='cleanup'){
  const resources=aws(['cloudformation','list-stack-resources','--stack-name','WinterShelf']).StackResourceSummaries;
  const table=prefix=>resources.find(row=>row.ResourceType==='AWS::DynamoDB::Table'&&row.LogicalResourceId.startsWith(prefix)).PhysicalResourceId;
  const books=table('BookCopies'),loans=table('Loans');
  const copy=aws(['dynamodb','get-item','--table-name',books,'--key',JSON.stringify({copyId:{S:state.copyId}}),'--consistent-read']).Item;
  if(copy)assert.equal(copy.title.S,'Pickup coordination — browser verification');
  if(state.loanId){const loan=aws(['dynamodb','get-item','--table-name',loans,'--key',JSON.stringify({loanId:{S:state.loanId}}),'--consistent-read']).Item;if(loan)assert.equal(loan.copyId.S,state.copyId);aws(['dynamodb','delete-item','--table-name',loans,'--key',JSON.stringify({loanId:{S:state.loanId}})]);}
  aws(['dynamodb','delete-item','--table-name',books,'--key',JSON.stringify({copyId:{S:state.copyId}})]);
  state.cleanedAt=new Date().toISOString();await save(state);console.log('Temporary browser coordination copy and loan removed.');
}else{
  Amplify.configure({Auth:{Cognito:{userPoolId:stack.UserPoolId,userPoolClientId:stack.UserPoolClientId}}});
  const owner=demo.accounts.find(account=>account.role==='owner');assert.ok((await signIn({username:owner.email,password:owner.password})).isSignedIn);
  const token=(await fetchAuthSession()).tokens.accessToken.toString();
  async function call(path,body){const response=await fetch(`${stack.ApiUrl}${path}`,{method:body===undefined?'GET':'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const result=await response.json();assert.ok(response.ok,`${path}: ${response.status} ${result.message??''}`);return result;}
  try{
    if(mode==='setup'){
      const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      await call('/books',{copyId:state.copyId,title:'Pickup coordination — browser verification',author:'Winter Shelf verification',category:'Other',condition:'Temporary browser test copy; no physical book is offered.',pickupLocation:'Demo campus library main entrance',availableFrom:today,availableUntil:new Date(Date.now()+14*86400000).toISOString().slice(0,10)});
      console.log('Created the labeled pickup-coordination copy. Request it in the borrower browser.');
    }else if(mode==='approve'){
      const matching=(await call('/me/incoming')).loans.filter(loan=>loan.copyId===state.copyId&&loan.status==='REQUESTED');assert.equal(matching.length,1);state.loanId=matching[0].loanId;await save(state);await call(`/loans/${state.loanId}/approve`,{});console.log('Demo owner approved the browser borrower’s request.');
    }else{
      assert.ok(state.loanId);const loan=(await call(`/loans/${state.loanId}`)).loan;assert.equal(loan.copyId,state.copyId);
      if(mode==='counter'){
        assert.equal(loan.pickupPlan?.state,'PROPOSED');
        await call(`/loans/${state.loanId}/pickup-proposal`,{proposalId:randomUUID(),expectedVersion:loan.pickupPlanVersion,at:new Date(Date.now()+30*60000).toISOString(),location:'Demo library west entrance',note:'Owner suggests the west entrance beside the notice board.'});console.log('Demo owner counter-proposed a new time and the west entrance.');
      }else if(mode==='pickup'){
        assert.match(code??'',/^\d{6}$/);await call(`/loans/${state.loanId}/pickup`,{code});console.log('Owner confirmed pickup using the borrower’s browser-generated code.');
      }else if(mode==='return'){
        await call(`/loans/${state.loanId}/return`,{});console.log('Owner confirmed return of the browser test copy.');
      }
    }
  }finally{await signOut();}
}
