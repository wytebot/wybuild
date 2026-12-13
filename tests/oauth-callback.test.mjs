import test from 'node:test';
import assert from 'node:assert/strict';
import { claimOAuthCallback, oauthCallbackClaimKey } from '../api/oauth-callback.mjs';

function memoryKv() {
  const values = new Map();
  return {
    values,
    async set(key, value, options = {}) {
      if (options.nx && values.has(key)) return null;
      values.set(key, value);
      return 'OK';
    },
  };
}

test('OAuth callback claim stores only a hash of the one-time GitHub code', async () => {
  const kv = memoryKv();
  const code = 'github-one-time-code-123456789';
  const key = oauthCallbackClaimKey(code);
  assert.notEqual(key.includes(code), true);
  assert.equal(await claimOAuthCallback({ kv, code, now: 1000 }), true);
  assert.deepEqual(kv.values.get(key), { claimedAt: 1000 });
});

test('OAuth callback code can only be claimed once, including concurrent callbacks', async () => {
  const kv = memoryKv();
  const code = 'github-one-time-code-123456789';
  const results = await Promise.all([
    claimOAuthCallback({ kv, code, now: 1000 }),
    claimOAuthCallback({ kv, code, now: 1000 }),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(results.filter(value => !value).length, 1);
});

test('different GitHub authorization codes have independent callback claims', async () => {
  const kv = memoryKv();
  assert.equal(await claimOAuthCallback({ kv, code: 'github-code-one-123456789' }), true);
  assert.equal(await claimOAuthCallback({ kv, code: 'github-code-two-123456789' }), true);
});

test('API claims the GitHub callback before its single-use token exchange', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../api/index.js', import.meta.url), 'utf8');
  const callback = source.slice(source.indexOf("if (path === 'auth/callback')"), source.indexOf("if (path === 'auth/native/exchange'"));
  assert.match(source, /import \{ claimOAuthCallback \} from '\.\/oauth-callback\.mjs'/);
  assert.ok(callback.indexOf('claimOAuthCallback') >= 0);
  assert.ok(callback.indexOf('claimOAuthCallback') < callback.indexOf("https://github.com/login/oauth/access_token"));
});

test('OAuth callback bounds storage, GitHub exchange and native handoff waits', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../api/index.js', import.meta.url), 'utf8');
  const callback = source.slice(source.indexOf("if (path === 'auth/callback')"), source.indexOf("if (path === 'auth/native/exchange'"));
  assert.match(source, /async function oauthStepWithTimeout\(/);
  assert.match(callback, /oauthStepWithTimeout\(\s*claimOAuthCallback/);
  assert.match(callback, /signal: AbortSignal\.timeout\(10000\)/);
  assert.match(callback, /oauthStepWithTimeout\(\s*Promise\.all\(\[\s*kv\.set\(handoffKey/);
});

test('GitHub /user profile request is included in bounded idempotent calls', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../api/index.js', import.meta.url), 'utf8');
  assert.ok(source.includes('/^\\/user(?:\\?|$)/.test(path)')); 
});
