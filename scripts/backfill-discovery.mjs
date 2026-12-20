// Adds the matching index key to existing books without changing listing data.
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
const aws = args => JSON.parse(execFileSync('aws', [...args, '--region', stack.Region, '--output', 'json', '--no-cli-pager'], { encoding:'utf8', windowsHide:true, env:{...process.env,AWS_CLI_OUTPUT_ENCODING:'UTF-8'} }).trim() || '{}');
const resources = aws(['cloudformation','list-stack-resources','--stack-name','WinterShelf']).StackResourceSummaries;
const table = resources.find(item => item.ResourceType === 'AWS::DynamoDB::Table' && item.LogicalResourceId.startsWith('BookCopies')).PhysicalResourceId;
const normalize = value => value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' ');
let cursor, updated = 0;
do {
  const page = aws(['dynamodb','scan','--table-name',table,...(cursor ? ['--exclusive-start-key',JSON.stringify(cursor)] : [])]);
  for (const item of page.Items ?? []) {
    if (!item.title?.S || !item.campusId?.S) continue;
    const titleKey = `${item.campusId.S}#${normalize(item.title.S)}`;
    if (item.titleKey?.S === titleKey) continue;
    aws(['dynamodb','update-item','--table-name',table,'--key',JSON.stringify({copyId:item.copyId}),'--update-expression','SET titleKey = :key','--condition-expression','title = :title AND campusId = :campus','--expression-attribute-values',JSON.stringify({':key':{S:titleKey},':title':item.title,':campus':item.campusId})]); updated++;
  }
  cursor = page.LastEvaluatedKey;
} while (cursor);
console.log(`Added title matching keys to ${updated} existing copies.`);
