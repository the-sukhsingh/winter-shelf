import {readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {DynamoDBClient} from '@aws-sdk/client-dynamodb';
import {DynamoDBDocumentClient,ScanCommand,UpdateCommand} from '@aws-sdk/lib-dynamodb';
import {GeoPlacesClient} from '@aws-sdk/client-geo-places';
import {geocodeBookLocation} from '../infra/functions/book-geocoding.ts';
import {locationSchema} from '../infra/functions/validation.ts';
import {geoCell,tenantGeoCell} from '../shared/nearby-rules.ts';
const stack=JSON.parse(await readFile(new URL('../cdk-outputs.json',import.meta.url),'utf8')).WinterShelf;
const context=JSON.parse(await readFile(new URL('../infra/cdk.json',import.meta.url),'utf8')).context;
const campusId=String(context.campusId ?? 'campus-001');
const resources=JSON.parse(execFileSync('aws',['cloudformation','list-stack-resources','--stack-name','WinterShelf','--region',stack.Region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true})).StackResourceSummaries;
const table=resources.find((r:any)=>r.ResourceType==='AWS::DynamoDB::Table'&&r.LogicalResourceId.startsWith('BookCopies'))?.PhysicalResourceId;
if(!table)throw new Error('Book table not found.');
const db=DynamoDBDocumentClient.from(new DynamoDBClient({region:stack.Region}));
const places=new GeoPlacesClient({region:stack.Region,maxAttempts:1,requestHandler:{requestTimeout:4000}});
let cursor:Record<string,any>|undefined;let updated=0,unresolved=0,skipped=0,changed=0;
do{
  const page=await db.send(new ScanCommand({TableName:table,ProjectionExpression:'copyId, #location, campusId, geoPoint',ExpressionAttributeNames:{'#location':'location'},ExclusiveStartKey:cursor,ConsistentRead:true}));
  for(const item of page.Items ?? []){
    if(item.campusId!==campusId||item.geoPoint){skipped++;continue;}
    const location=locationSchema.safeParse(item.location);
    if(!location.success){skipped++;continue;}
    const point=await geocodeBookLocation(location.data,places);
    if(!point){unresolved++;continue;}
    try{
      await db.send(new UpdateCommand({TableName:table,Key:{copyId:item.copyId},UpdateExpression:'SET geoPoint = :point, geoCell = :cell',ConditionExpression:'attribute_exists(copyId) AND campusId = :campus AND #location = :location AND attribute_not_exists(geoPoint)',ExpressionAttributeNames:{'#location':'location'},ExpressionAttributeValues:{':point':point,':cell':tenantGeoCell(campusId,geoCell(point)),':campus':campusId,':location':item.location}}));updated++;
    }catch(error){if((error as Error).name==='ConditionalCheckFailedException')changed++;else throw error;}
  }
  cursor=page.LastEvaluatedKey;
}while(cursor);
const report={checkedAt:new Date().toISOString(),updated,unresolved,skipped,changedDuringBackfill:changed,note:'Derived only public area/city centers for records with an existing valid location. No owner/device coordinates were collected. Location and existing loan data were preserved.'};
await writeFile(new URL('../artifacts/nearby-backfill.json',import.meta.url),JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));
