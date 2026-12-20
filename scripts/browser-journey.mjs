import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, QueryCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';
const mode=process.argv[2];assert.ok(['setup','return','inspect','cleanup'].includes(mode));
const stack=JSON.parse(await readFile(new URL('../cdk-outputs.json',import.meta.url),'utf8')).WinterShelf;
const demo=JSON.parse(await readFile(new URL('../.env.demo',import.meta.url),'utf8'));assert.equal(demo.pool,stack.UserPoolId);
const path=new URL('../artifacts/browser-journey.json',import.meta.url);const save=state=>writeFile(path,JSON.stringify(state,null,2));let state;
if(mode==='setup'){
  try{assert.ok(JSON.parse(await readFile(path,'utf8')).cleanedAt,'Clean up the previous browser journey fixture first.');}catch(error){if(error.code!=='ENOENT')throw error;}
  state={copyId:randomUUID(),loanId:randomUUID(),createdAt:new Date().toISOString(),cleanedAt:null};await save(state);
}else{state=JSON.parse(await readFile(path,'utf8'));assert.ok(!state.cleanedAt,'Fixture is already cleaned.');}
if(mode==='cleanup'){
  const resources=JSON.parse(execFileSync('aws',['cloudformation','list-stack-resources','--stack-name','WinterShelf','--region',stack.Region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true})).StackResourceSummaries;
  const table=prefix=>resources.find(row=>row.ResourceType==='AWS::DynamoDB::Table'&&row.LogicalResourceId.startsWith(prefix)).PhysicalResourceId;
  const db=DynamoDBDocumentClient.from(new DynamoDBClient({region:stack.Region}));let cursor;
  do{const page=await db.send(new QueryCommand({TableName:table('BookJourney'),KeyConditionExpression:'copyId = :copy',ExpressionAttributeValues:{':copy':state.copyId},ExclusiveStartKey:cursor,ConsistentRead:true}));for(const entry of page.Items??[])await db.send(new DeleteCommand({TableName:table('BookJourney'),Key:{copyId:state.copyId,entryId:entry.entryId}}));cursor=page.LastEvaluatedKey;}while(cursor);
  await db.send(new DeleteCommand({TableName:table('Loans'),Key:{loanId:state.loanId}}));await db.send(new DeleteCommand({TableName:table('BookCopies'),Key:{copyId:state.copyId}}));state.cleanedAt=new Date().toISOString();await save(state);console.log('Temporary browser journey copy, note, history and loan removed.');
}else{
  Amplify.configure({Auth:{Cognito:{userPoolId:stack.UserPoolId,userPoolClientId:stack.UserPoolClientId}}});const tokens={};
  for(const account of demo.accounts.filter(account=>mode==='setup'||account.role==='owner')){await signOut();assert.ok((await signIn({username:account.email,password:account.password})).isSignedIn);tokens[account.role]=(await fetchAuthSession()).tokens.accessToken.toString();}
  async function call(path,role,body){const response=await fetch(`${stack.ApiUrl}${path}`,{method:body===undefined?'GET':'POST',headers:{Authorization:`Bearer ${tokens[role]}`,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});const data=await response.json();assert.ok(response.ok,`${path}: ${response.status} ${data.message??''}`);return data;}
  try{
    if(mode==='setup'){
      const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());const due=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
      await call('/books','owner',{copyId:state.copyId,title:'Book journey — browser verification',author:'Winter Shelf verification',category:'Other',condition:'Temporary journey test copy; no physical book is offered.',pickupLocation:'Private demo pickup spot',availableFrom:today,availableUntil:due});
      await call('/loans','borrower',{loanId:state.loanId,copyId:state.copyId,pickupDate:today,dueDate:due});await call(`/loans/${state.loanId}/approve`,'owner',{});const issued=await call(`/loans/${state.loanId}/pickup-code`,'borrower',{});await call(`/loans/${state.loanId}/pickup`,'owner',{code:issued.code});
      console.log('Normal authenticated request, approval and pickup completed. The browser fixture is BORROWED; no journey entry exists yet.');
    }else if(mode==='return'){
      await call(`/loans/${state.loanId}/return`,'owner',{});console.log('Demo owner confirmed return; the completed journey entry is now available.');
    }else{
      const entries=(await call(`/books/${state.copyId}/journey`,'owner')).entries;
      assert.equal(entries.length,1);const note=entries[0].note;assert.ok(note);
      console.log(`Owner sees one completed exchange and the reader note. Named: ${!!note.readerName}. Private loan fields absent: ${!['loanId','borrowerId','pickupLocation','pickupPlan'].some(key=>key in entries[0])}.`);
      state.lastInspection={at:new Date().toISOString(),entries:entries.length,named:!!note.readerName,privateFieldsAbsent:!['loanId','borrowerId','pickupLocation','pickupPlan'].some(key=>key in entries[0])};await save(state);
    }
  }finally{await signOut();}
}
