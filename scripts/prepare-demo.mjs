// Admin-created showcase accounts; these do not demonstrate email verification.
// Credentials stay in the gitignored .env.demo file and are never logged.
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';

const config = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
const statePath = new URL('../.env.demo', import.meta.url);
const mode = process.argv[2] ?? 'setup';
if (!['setup', 'check', 'wishes'].includes(mode)) throw new Error('Use setup, check or wishes.');
const aws = args => {
  try { return JSON.parse(execFileSync('aws', [...args, '--region', config.Region, '--output', 'json', '--no-cli-pager'], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, AWS_CLI_OUTPUT_ENCODING: 'UTF-8' } }).trim() || '{}'); }
  catch { throw new Error(`Demo AWS operation failed: ${args[0]} ${args[1]}`); }
};
let state;
try { state = JSON.parse(await readFile(statePath, 'utf8')); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
if (!state) {
  if (mode !== 'setup') throw new Error('Run setup first.');
  state = { pool: config.UserPoolId, createdAt: new Date().toISOString(), books: [], accounts: ['owner', 'borrower'].map(role => ({ role, email: `winter-shelf-demo-${role}-${randomUUID()}@example.invalid`, password: `Ws1!${randomBytes(24).toString('base64url')}`, created: false })) };
  await writeFile(statePath, JSON.stringify(state, null, 2), { mode: 0o600 });
}
if (state.pool !== config.UserPoolId) throw new Error('Demo belongs to another user pool.');
const save = () => writeFile(statePath, JSON.stringify(state, null, 2), { mode: 0o600 });
Amplify.configure({ Auth: { Cognito: { userPoolId: config.UserPoolId, userPoolClientId: config.UserPoolClientId } } });
async function call(route, token, body, method = 'POST') {
  const response = await fetch(`${config.ApiUrl}${route}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Origin: config.WebsiteUrl }, body: method === 'GET' ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  const data = await response.json();
  if (!response.ok) throw new Error(`${route}: ${response.status} ${data.message ?? ''}`);
  if (config.WebsiteUrl && response.headers.get('access-control-allow-origin') !== config.WebsiteUrl) throw new Error('Hosted-origin API CORS check failed.');
  return data;
}
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const until = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
const catalog = [
  ['The Snow Queen', 'Hans Christian Andersen', 'Fantasy'],
  ['A Christmas Carol', 'Charles Dickens', 'Fiction'],
  ['The Secret Garden', 'Frances Hodgson Burnett', 'Fiction'],
  ['The Adventures of Sherlock Holmes', 'Arthur Conan Doyle', 'Mystery'],
];
for (const account of state.accounts) {
  if (!account.created) {
    // Recover a setup interrupted after account creation without duplicating it.
    let exists = false;
    try { aws(['cognito-idp', 'admin-get-user', '--user-pool-id', config.UserPoolId, '--username', account.email]); exists = true; } catch {}
    if (!exists) aws(['cognito-idp', 'admin-create-user', '--user-pool-id', config.UserPoolId, '--username', account.email, '--message-action', 'SUPPRESS', '--user-attributes', JSON.stringify([{ Name: 'email', Value: account.email }, { Name: 'email_verified', Value: 'true' }])]);
    aws(['cognito-idp', 'admin-set-user-password', '--user-pool-id', config.UserPoolId, '--username', account.email, '--password', account.password, '--permanent']);
    account.created = true; await save();
  }
  try {
    await signIn({ username: account.email, password: account.password });
    const token = (await fetchAuthSession()).tokens.accessToken.toString();
    if (mode === 'setup') await call('/me', token, { location: {state:'Maharashtra',city:'Mumbai',area:'Andheri'}, displayName: account.role === 'owner' ? 'Demo · campus librarian' : 'Demo · winter reader' }, 'PUT');
    await call('/me', token, undefined, 'GET');
    if (mode === 'wishes') {
      await call('/wishes', token, account.role === 'owner' ? { title: 'The Hobbit', author: 'J. R. R. Tolkien', note: 'Demo wish: looking for an adventure to read over winter break.' } : { title: 'The Snow Queen', author: 'Hans Christian Andersen', note: 'Demo wish: a winter fairy tale for the reading room.' });
      console.log(`${account.role}: showcase wish ready.`);
    }
    if (account.role === 'owner' && mode === 'setup') {
      for (let index = 0; index < catalog.length; index++) {
        let book = state.books[index];
        if (!book) { book = { copyId: randomUUID(), index }; state.books[index] = book; await save(); }
        if (book.published) continue;
        const [title, author, category] = catalog[index];
        await call('/books', token, { copyId: book.copyId, title, author, category, condition: 'Hackathon demo copy — sample listing for a live borrowing demonstration. No physical book is offered.', pickupLocation: 'Demo · campus library entrance', availableFrom: today, availableUntil: until });
        book.published = true; await save();
      }
    }
    await call('/books?state=Maharashtra&city=Mumbai', token, undefined, 'GET');
    if (mode === 'check') {
      const inbox = await call('/me/notifications', token, undefined, 'GET');
      const actionable = inbox.notifications.filter(item => item.available && item.wishOpen);
      console.log(`${account.role}: ${actionable.length} actionable book match(es); Hobbit match: ${actionable.some(item => item.title === 'The Hobbit')}.`);
    }
    console.log(`${account.role}: authenticated; profile, catalog and hosted-origin CORS passed.`);
  } finally { await signOut(); }
}
console.log('Demo ready. Private credentials: .env.demo (gitignored). No credentials were printed.');
