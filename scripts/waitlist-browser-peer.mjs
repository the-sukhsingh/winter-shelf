import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Amplify } from 'aws-amplify';
import { signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';
const stack = JSON.parse(await readFile(new URL('../cdk-outputs.json', import.meta.url), 'utf8')).WinterShelf;
const fixture = JSON.parse(await readFile(new URL('../artifacts/waitlist-fixtures.json', import.meta.url), 'utf8'));
assert.ok(fixture.browserLoanId && fixture.loanIds.includes(fixture.browserLoanId));
assert.ok(fixture.browserCopyId && fixture.copyIds.includes(fixture.browserCopyId));
const demo = JSON.parse(await readFile(new URL('../.env.demo', import.meta.url), 'utf8')); assert.equal(demo.pool, stack.UserPoolId);
const owner = demo.accounts.find(account => account.role === 'owner');
Amplify.configure({ Auth: { Cognito: { userPoolId: stack.UserPoolId, userPoolClientId: stack.UserPoolClientId } } });
try {
  await signOut(); assert.ok((await signIn({ username: owner.email, password: owner.password })).isSignedIn);
  const token = (await fetchAuthSession()).tokens.accessToken.toString();
  const result = await fetch(`${stack.ApiUrl}/loans/${fixture.browserLoanId}/return`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30000) });
  const data = await result.json(); assert.equal(result.status, 200, data.message); assert.equal(data.loan.copyId, fixture.browserCopyId); assert.equal(data.loan.status, 'RETURNED'); console.log('Synthetic owner confirmed return of the isolated browser waitlist copy.');
  const temporary = JSON.parse(await readFile(new URL('../.env.waitlist-test', import.meta.url), 'utf8'));
  assert.equal(temporary.pool, stack.UserPoolId);
  for (const account of [demo.accounts.find(row => row.role === 'borrower'), temporary.accounts.find(row => row.role === 'second')]) {
    await signOut(); assert.ok((await signIn({ username: account.email, password: account.password })).isSignedIn);
    const access = (await fetchAuthSession()).tokens.accessToken.toString(); let delivered = false;
    for (let attempt = 0; attempt < 24; attempt++) {
      let cursor;
      do {
        const response = await fetch(`${stack.ApiUrl}/me/alerts${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, { headers: { Authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(30000) });
        assert.equal(response.status, 200); const page = await response.json();
        if (page.alerts.some(row => row.kind === 'WAITLIST_AVAILABLE' && row.copyId === fixture.browserCopyId && row.current)) delivered = true;
        cursor = page.nextCursor;
      } while (cursor && !delivered);
      if (delivered) break; await new Promise(resolve => setTimeout(resolve, 2500));
    }
    assert.ok(delivered, 'Each waiting reader must receive a real return-stream alert.');
  }
  console.log('Both waiting readers received a real return-stream availability alert.');
} finally { await signOut(); }
