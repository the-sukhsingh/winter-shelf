import { readFile, writeFile } from 'node:fs/promises';
const outputs = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8'));
const stack = outputs.WinterShelf;
if (!stack?.ApiUrl || !stack?.UserPoolId || !stack?.UserPoolClientId) throw new Error('Missing WinterShelf outputs. Run npm run deploy first.');
await writeFile(new URL('../apps/web/.env.local', import.meta.url), `VITE_API_URL=${stack.ApiUrl}\nVITE_USER_POOL_ID=${stack.UserPoolId}\nVITE_USER_POOL_CLIENT_ID=${stack.UserPoolClientId}\n`);
console.log('Created apps/web/.env.local from CDK outputs. Restart Vite to use AWS.');
