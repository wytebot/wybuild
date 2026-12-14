import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { consumeHandoff, handoffKey, pendingKey, pkceChallenge, pollHandoff, storePendingHandoff } from '../api/native-handoff.mjs';

function memoryKv() {
  const data = new Map();
  return { data, async get(k) { return data.get(k) ?? null; }, async set(k, v, o = {}) { if (o.nx && data.has(k)) return null; data.set(k, v); return 'OK'; }, async del(k) { return data.delete(k) ? 1 : 0; } };
}
const verifier = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const challenge = pkceChallenge(verifier);
const code = 'abcdefghijklmnopqrstuvwxyz_0123456789-ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const seed = async (kv) => {
  await kv.set(handoffKey(code), { challenge, session: { login: 'tester' }, createdAt: 1000 });
  await storePendingHandoff({ kv, challenge, code, now: 1000 });
};

test('poll reports pending until the callback has stored a hand-off', async () => {
  const kv = memoryKv();
  assert.equal(await pollHandoff({ kv, verifier, now: 1500 }), null);
});

test('poll redeems the hand-off with the PKCE verifier exactly once', async () => {
  const kv = memoryKv(); await seed(kv);
  const record = await pollHandoff({ kv, verifier, now: 1500 });
  assert.equal(record.session.login, 'tester');
  assert.equal(await pollHandoff({ kv, verifier, now: 1600 }), null, 'pending key is gone after redemption');
  await assert.rejects(() => consumeHandoff({ kv, code, verifier, now: 1700 }), e => e.code === 'HANDOFF_EXPIRED' || e.code === 'HANDOFF_REPLAY');
});

test('a verifier that does not match the challenge cannot find or redeem the hand-off', async () => {
  const kv = memoryKv(); await seed(kv);
  const other = 'a'.repeat(64);
  assert.equal(await pollHandoff({ kv, verifier: other, now: 1500 }), null);
  assert.ok(await kv.get(handoffKey(code)), 'the real hand-off is untouched');
});

test('an expired hand-off is cleaned up and reported as expired', async () => {
  const kv = memoryKv(); await seed(kv);
  await assert.rejects(() => pollHandoff({ kv, verifier, now: 1000 + 121001 }), e => e.code === 'HANDOFF_EXPIRED');
  assert.equal(kv.data.has(pendingKey(challenge)), false);
});

test('malformed verifiers are rejected before touching storage', async () => {
  await assert.rejects(() => pollHandoff({ kv: memoryKv(), verifier: 'short' }), e => e.code === 'BAD_HANDOFF');
});

test('pending key stores only a digest of the challenge', () => {
  assert.equal(pendingKey(challenge).includes(challenge), false);
});

test('API exposes the poll route, allows it from the native origin and shares one session issuer', () => {
  const api = fs.readFileSync(new URL('../api/index.js', import.meta.url), 'utf8');
  assert.match(api, /path === 'auth\/native\/poll' && post/);
  assert.match(api, /path === 'auth\/native\/exchange' \|\| path === 'auth\/native\/poll'/);
  assert.equal((api.match(/await issueNativeSession\(record\)/g) || []).length, 2);
  const callback = api.slice(api.indexOf("if (path === 'auth/callback')"), api.indexOf("if (path === 'auth/native/exchange'"));
  assert.match(callback, /storePendingHandoff\(/);
  assert.match(callback, /access_denied/);
});

test('login screen uses the hook: deep link, polling and manual code share one single-flight redeem', () => {
  const hook = fs.readFileSync(new URL('../src/services/useNativeGithubLogin.ts', import.meta.url), 'utf8');
  const screen = fs.readFileSync(new URL('../src/components/LoginScreen.tsx', import.meta.url), 'utf8');
  assert.match(screen, /useNativeGithubLogin\(/);
  assert.match(hook, /if \(busy\.current\) return false;/);
  assert.match(hook, /api\.pollNativeLogin\(/);
  assert.match(hook, /api\.exchangeNativeCode\(/);
  assert.match(hook, /appStateChange/);
  assert.match(hook, /MAX_WAIT_MS/);
});
