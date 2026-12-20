// Publish only static assets; existing hashed assets stay available for open tabs.
import { execFileSync } from 'node:child_process';
import { readFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
if (!stack.WebsiteBucket || !stack.WebsiteDistributionId || !stack.WebsiteUrl) throw new Error('Deploy the CDK hosting resources first.');
const aws = args => execFileSync('aws', [...args, '--region', stack.Region, '--no-cli-pager'], { cwd: root, stdio: 'inherit', windowsHide: true });
await import('./configure-web.mjs');
// npm.cmd needs a shell on Windows; this command contains no interpolated input.
execFileSync(process.platform === 'win32' ? 'cmd.exe' : 'npm', process.platform === 'win32' ? ['/d', '/s', '/c', 'npm run build'] : ['run', 'build'], { cwd: root, stdio: 'inherit', windowsHide: true });
const dist = fileURLToPath(new URL('../apps/web/dist/', import.meta.url));
await access(`${dist}/index.html`);
aws(['s3', 'sync', dist, `s3://${stack.WebsiteBucket}`, '--exclude', 'index.html', '--exclude', 'assets/*', '--cache-control', 'public,max-age=300']);
aws(['s3', 'sync', `${dist}/assets`, `s3://${stack.WebsiteBucket}/assets`, '--cache-control', 'public,max-age=31536000,immutable']);
aws(['s3', 'cp', `${dist}/index.html`, `s3://${stack.WebsiteBucket}/index.html`, '--cache-control', 'no-cache,no-store,must-revalidate', '--content-type', 'text/html; charset=utf-8']);
aws(['cloudfront', 'create-invalidation', '--distribution-id', stack.WebsiteDistributionId, '--paths', '/index.html', '/', '/favicon.svg']);
console.log(`Winter Shelf published: ${stack.WebsiteUrl}`);
