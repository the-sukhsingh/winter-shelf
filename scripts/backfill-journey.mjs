import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
const stack=JSON.parse(await readFile(new URL('../cdk-outputs.json',import.meta.url),'utf8')).WinterShelf;
const resources=JSON.parse(execFileSync('aws',['cloudformation','list-stack-resources','--stack-name','WinterShelf','--region',stack.Region,'--output','json','--no-cli-pager'],{encoding:'utf8',windowsHide:true})).StackResourceSummaries;
const table=prefix=>resources.find(row=>row.ResourceType==='AWS::DynamoDB::Table'&&row.LogicalResourceId.startsWith(prefix)).PhysicalResourceId;
const db=DynamoDBDocumentClient.from(new DynamoDBClient({region:stack.Region}),{marshallOptions:{removeUndefinedValues:true}});
const loans=table('Loans'),books=table('BookCopies'),journey=table('BookJourney');let cursor,added=0;
do{
  const page=await db.send(new ScanCommand({TableName:loans,FilterExpression:'#s = :returned',ExpressionAttributeNames:{'#s':'status'},ExpressionAttributeValues:{':returned':'RETURNED'},ExclusiveStartKey:cursor}));
  for(const loan of page.Items??[]){
    if(!loan.returnedAt)continue;const copy=(await db.send(new GetCommand({TableName:books,Key:{copyId:loan.copyId},ConsistentRead:true}))).Item;
    if(!copy||copy.campusId!==loan.campusId)continue;
    const item={copyId:loan.copyId,entryId:`${loan.returnedAt}#${createHash('sha256').update(loan.loanId).digest('hex')}`,loanId:loan.loanId,borrowerId:loan.borrowerId,campusId:loan.campusId,returnedAt:loan.returnedAt,noteVersion:loan.journeyNoteVersion??0,...(loan.journeyNote?.text?{note:loan.journeyNote,noteAuthorName:loan.journeyNote.shareName?loan.borrowerName:undefined}:{})};
    try{await db.send(new PutCommand({TableName:journey,Item:item,ConditionExpression:'attribute_not_exists(copyId) AND attribute_not_exists(entryId)'}));added++;}catch(error){if(error.name!=='ConditionalCheckFailedException')throw error;}
  }
  cursor=page.LastEvaluatedKey;
}while(cursor);
console.log(`Added ${added} historical completed exchanges. Existing journey entries and notes were preserved.`);
