import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID,randomBytes} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,UpdateCommand,DeleteCommand} from '@aws-sdk/lib-dynamodb';
import {GeoPlacesClient} from '@aws-sdk/client-geo-places';
import {Amplify} from 'aws-amplify';
import {signIn,signOut,fetchAuthSession} from 'aws-amplify/auth';
import {geocodeBookLocation} from '../infra/functions/book-geocoding.ts';
import {geoCell,tenantGeoCell,nearbyCells,nearbyBooks,type NearbyRadius} from '../shared/nearby-rules.ts';
const stack=JSON.parse(await readFile(new URL('../cdk-outputs.json',import.meta.url),'utf8')).WinterShelf;
const passed:string[]=[];const pass=(label:string)=>{passed.push(label);console.log(`PASS ${label}`);};
if(process.argv.includes('--geocoding-only')){
  const places=new GeoPlacesClient({region:stack.Region,maxAttempts:1,requestHandler:{requestTimeout:4000}});
  for(const location of [{state:'Maharashtra',city:'Mumbai',area:'Andheri West'},{state:'Maharashtra',city:'Mumbai'}]){
    const point=await geocodeBookLocation(location,places);assert.ok(point,'Public sample center resolves');assert.equal(point.basis,location.area?'area':'city');
  }
  pass('Public sample city and neighborhood centers resolve with storage intent');
  process.exit(0);
}
const aws=(args:string[])=>{try{return JSON.parse(execFileSync('aws',[...args,'--region',stack.Region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,AWS_CLI_OUTPUT_ENCODING:'UTF-8'}}).trim()||'{}');}catch{throw new Error(`AWS CLI operation failed: ${args[0]} ${args[1]}`);}};
const resources=aws(['cloudformation','list-stack-resources','--stack-name','WinterShelf']).StackResourceSummaries;
const table=(name:string)=>resources.find((r:any)=>r.ResourceType==='AWS::DynamoDB::Table'&&r.LogicalResourceId.startsWith(name)).PhysicalResourceId;
const booksTable=table('BookCopies'),usersTable=table('Users');
const db=DynamoDBDocumentClient.from(new DynamoDBClient({region:stack.Region}));
Amplify.configure({Auth:{Cognito:{userPoolId:stack.UserPoolId,userPoolClientId:stack.UserPoolClientId}}});
const username=`winter-nearby-${randomUUID()}@example.invalid`,password=`Ws1!${randomBytes(24).toString('base64url')}`;
let createdIdentity=false,userId:string|undefined,token:string|undefined;const copies:string[]=[];
async function call(path:string,body?:unknown,expected=200,authenticated=true,method=body?'POST':'GET'){
 const result=await fetch(`${stack.ApiUrl}${path}`,{method,headers:{'Content-Type':'application/json',...(authenticated&&token?{Authorization:`Bearer ${token}`}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
 const data=await result.json();assert.equal(result.status,expected,`${path}: ${result.status} ${data.message??''}`);return data;
}
try{
 await call('/books/nearby',{cells:['400:1000']},401,false);pass('Nearby candidates require authentication');
 aws(['cognito-idp','admin-create-user','--user-pool-id',stack.UserPoolId,'--username',username,'--message-action','SUPPRESS','--user-attributes',JSON.stringify([{Name:'email',Value:username},{Name:'email_verified',Value:'true'}])]);createdIdentity=true;
 aws(['cognito-idp','admin-set-user-password','--user-pool-id',stack.UserPoolId,'--username',username,'--password',password,'--permanent']);
 await signOut();assert.ok((await signIn({username,password})).isSignedIn);const session=await fetchAuthSession();token=session.tokens!.accessToken.toString();userId=String(session.tokens!.accessToken.payload.sub);
 const profile=await fetch(`${stack.ApiUrl}/me`,{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({displayName:'Nearby verification',location:{state:'Maharashtra',city:'Mumbai',area:'Andheri West'}})});assert.equal(profile.status,200);
 const center={lat:19.12,lon:72.84};const fixtureDistances=[2,7,18,30];
 for(const km of fixtureDistances){
  const copyId=randomUUID();const today=new Date().toISOString().slice(0,10);
  const result=await call('/books',{copyId,title:`Nearby verification ${copyId}`,author:'Winter Shelf verification',category:'Other',condition:'Temporary synthetic location fixture. No physical book is offered.',pickupLocation:'Public verification spot',availableFrom:today,availableUntil:new Date(Date.now()+14*86400000).toISOString().slice(0,10)},201);copies.push(copyId);
  assert.equal(result.book.geoPoint?.basis,'area','Listing geocoder supplies an area center');
  if(km===2){
    const unresolved=await call(`/books/${copyId}/location`,{state:'Maharashtra',city:'Mumbai',area:`Unresolvable test area ${copyId}`},200,true,'PUT');
    assert.equal(unresolved.book.geoPoint,undefined,'A failed location lookup removes the stale center');
    const restored=await call(`/books/${copyId}/location`,{state:'Maharashtra',city:'Mumbai',area:'Andheri West'},200,true,'PUT');
    assert.equal(restored.book.geoPoint?.basis,'area');pass('Location edits clear stale centers and resolve recognized areas again');
  }

  const point={lat:center.lat+km/6371.0088*180/Math.PI,lon:center.lon,basis:'area'};
  // These synthetic coordinates belong only to disposable test listings, never a user device.
  await db.send(new UpdateCommand({TableName:booksTable,Key:{copyId},UpdateExpression:'SET geoPoint = :point, geoCell = :cell',ConditionExpression:'ownerId = :owner',ExpressionAttributeValues:{':owner':userId,':point':point,':cell':tenantGeoCell(result.book.campusId,geoCell(point))}}));
 }
 pass('New listings receive server-derived approximate centers');
 async function candidates(radiusKm:NearbyRadius){const books:any[]=[];let cursor:string|undefined;for(let page=0;page<100;page++){const result=await call('/books/nearby',{cells:nearbyCells(center,radiusKm),...(cursor?{cursor}:{})});books.push(...result.books);cursor=result.nextCursor;if(!cursor)return books;}throw new Error('Nearby pagination did not finish');}
 for(const radiusKm of [5,10,25] as const){
  let found:string[]=[];for(let attempt=0;attempt<15;attempt++){
    found=nearbyBooks((await candidates(radiusKm)).filter(book=>copies.includes(book.copyId)),{center,radiusKm}).map((book:any)=>book.copyId);
    if(found.length===fixtureDistances.filter(km=>km<=radiusKm).length)break;
    await new Promise(resolve=>setTimeout(resolve,1000));
  }
  assert.deepEqual(found,copies.filter((_,i)=>fixtureDistances[i]<=radiusKm));pass(`${radiusKm} km includes only the expected synthetic listing centers, nearest first`);
 }
 await call('/books/nearby',{cells:nearbyCells(center,5),lat:center.lat,lon:center.lon},400);
 pass('Nearby API rejects precise device coordinate fields');
}finally{
 const cleanupErrors:string[]=[];
 for(const copyId of copies)try{await db.send(new DeleteCommand({TableName:booksTable,Key:{copyId},ConditionExpression:'ownerId = :owner',ExpressionAttributeValues:{':owner':userId}}));}catch{cleanupErrors.push('test listing');}
 if(userId)try{await db.send(new DeleteCommand({TableName:usersTable,Key:{userId}}));}catch{cleanupErrors.push('test profile');}
 if(createdIdentity)try{aws(['cognito-idp','admin-delete-user','--user-pool-id',stack.UserPoolId,'--username',username]);}catch{cleanupErrors.push('test identity');}
 await signOut();await writeFile(new URL('../artifacts/nearby-verification.json',import.meta.url),JSON.stringify({checkedAt:new Date().toISOString(),passed,cleanupComplete:cleanupErrors.length===0,cleanupErrors,note:'Disposable synthetic listing centers tested all radii. No user/device coordinates are recorded.'},null,2));
 if(cleanupErrors.length)throw new Error('Temporary fixture cleanup needs attention');
 console.log('Temporary nearby listings, profile, and identity removed.');
}
