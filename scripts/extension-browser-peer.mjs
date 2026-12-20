import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';
const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
const fixture = JSON.parse(await readFile(new URL('../artifacts/extension-fixtures.json', import.meta.url), 'utf8'));
assert.ok(fixture.browserLoanId && fixture.loanIds.includes(fixture.browserLoanId), 'Browser fixture must be explicitly registered.');
const demo = JSON.parse(await readFile(new URL('../.env.demo', import.meta.url), 'utf8')); assert.equal(demo.pool, stack.UserPoolId);
const owner = demo.accounts.find(account => account.role === 'owner');
const action = process.argv[2]; assert.ok(['approve', 'decline', 'return'].includes(action));
Amplify.configure({ Auth: { Cognito: { userPoolId: stack.UserPoolId, userPoolClientId: stack.UserPoolClientId } } });
try {
  await signOut(); assert.ok((await signIn({ username: owner.email, password: owner.password })).isSignedIn);
  const token = (await fetchAuthSession()).tokens.accessToken.toString();
  const call = async (path, body) => {
    const response = await fetch(`${stack.ApiUrl}${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
    const data = await response.json(); assert.equal(response.status, 200, data.message); return data;
  };
  const loan = (await call(`/loans/${fixture.browserLoanId}`)).loan;
  assert.equal(loan.status, 'BORROWED');
  const body = action === 'return' ? {} : { requestId: loan.extension?.requestId, expectedVersion: loan.extensionVersion };
  if (action !== 'return') assert.equal(loan.extension?.state, 'PENDING');
  const updated = (await call(`/loans/${fixture.browserLoanId}/${action === 'return' ? 'return' : `extension-${action}`}`, body)).loan;
  console.log(JSON.stringify({ status: updated.status, dueDate: updated.dueDate, extensionState: updated.extension?.state, extensionVersion: updated.extensionVersion }));
} finally { await signOut(); }
