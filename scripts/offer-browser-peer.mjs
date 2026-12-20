import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';
const stack=JSON.parse(await readFile(new URL('../cdk-outputs.json',import.meta.url),'utf8')).WinterShelf;
const file=new URL(process.argv.includes('--preferences')?'../artifacts/notification-preference-fixtures.json':'../artifacts/waitlist-offer-fixtures.json',import.meta.url);const fixture=JSON.parse(await readFile(file,'utf8'));
assert.ok(fixture.browserCopyId&&fixture.copyIds.includes(fixture.browserCopyId));
const demo=JSON.parse(await readFile(new URL('../.env.demo',import.meta.url),'utf8'));assert.equal(demo.pool,stack.UserPoolId);
const action=process.argv[2];assert.ok(['approve','decline','complete'].includes(action));
Amplify.configure({Auth:{Cognito:{userPoolId:stack.UserPoolId,userPoolClientId:stack.UserPoolClientId}}});
const tokens={};let borrowerId;
async function call(path,role,body){const response=await fetch(`${stack.ApiUrl}${path}`,{method:body===undefined?'GET':'POST',headers:{Authorization:`Bearer ${tokens[role]}`,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const data=await response.json();assert.equal(response.status,200,data.message);return data;}
try{
  for(const role of ['borrower','owner']){const account=demo.accounts.find(row=>row.role===role);await signOut();assert.ok((await signIn({username:account.email,password:account.password})).isSignedIn);const session=await fetchAuthSession();tokens[role]=session.tokens.accessToken.toString();if(role==='borrower')borrowerId=session.tokens.accessToken.payload.sub;}
  const state=await call(`/books/${fixture.browserCopyId}/waitlist`,'borrower');
  const loanId=state.offer?.loanId??fixture.browserClaimLoanId;assert.ok(loanId,'Claim the browser offer first.');
  if(!fixture.loanIds.includes(loanId)){assert.equal(state.offer.state,'CLAIMED');fixture.loanIds.push(loanId);}fixture.browserClaimLoanId=loanId;await writeFile(file,JSON.stringify(fixture,null,2));
  let loan=(await call(`/loans/${loanId}`,'owner')).loan;assert.equal(loan.copyId,fixture.browserCopyId);assert.equal(loan.borrowerId,borrowerId);assert.ok(loan.waitlistOfferId);
  if(action==='complete'){
    if(loan.status==='REQUESTED')loan=(await call(`/loans/${loanId}/approve`,'owner',{})).loan;
    if(loan.status==='APPROVED'){const {code}=await call(`/loans/${loanId}/pickup-code`,'borrower',{});loan=(await call(`/loans/${loanId}/pickup`,'owner',{code})).loan;}
    if(loan.status==='BORROWED')loan=(await call(`/loans/${loanId}/return`,'owner',{})).loan;assert.equal(loan.status,'RETURNED');
  }else loan=(await call(`/loans/${loanId}/${action}`,'owner',{})).loan;
  console.log(JSON.stringify({status:loan.status,dueDate:loan.dueDate,claimedFromWaitlist:true}));
}finally{await signOut();}
