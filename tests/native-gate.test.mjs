// Drives the real API handler: allowlist, kill switch and what gets logged.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { register } from 'node:module';

globalThis.__wbStore = new Map();
register('./helpers/native-stubs.mjs', import.meta.url);
const { default: handler } = await import('../api/index.js');
const { NATIVE_KILL_KEY, specHash } = await import('../lib/native-gate.js');

const SECRET = 'test-only-session-secret-value';
const cookieFor = (login) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', crypto.createHash('sha256').update(SECRET).digest(), iv);
  const ct = Buffer.concat([c.update(JSON.stringify({ login, token: 'fake', exp: Date.now() + 60_000 })), c.final()]);
  return `wb_session=${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url')}`;
};
const SPEC = {
  appName: 'PrivateName', packageId: 'com.acme.secretapp', versionName: '1.0', versionCode: 1,
  buildCommand: 'npm run build', outputDirectory: 'dist',
};

async function call(login, { spec = SPEC, path = 'native/build' } = {}) {
  const logs = [], sent = [];
  const { log, error } = console, realFetch = globalThis.fetch;
  console.log = console.error = (...a) => logs.push(a.join(' '));
  globalThis.fetch = async (url, init) => {
    const target = String(url); sent.push({ url: target, init });
    if (target.includes('/actions/secrets?')) return Response.json({ secrets: ['WB_KEYSTORE_BASE64', 'WB_KEYSTORE_PASSWORD', 'WB_KEY_ALIAS', 'WB_KEY_PASSWORD'].map((name) => ({ name })) });
    return new Response(null, { status: 204 });
  };
  const out = {};
  const res = { setHeader() {}, end(s) { out.body = JSON.parse(s); }, set statusCode(v) { out.status = v; }, get statusCode() { return out.status; } };
  const post = path === 'native/build';
  try {
    await handler({ method: post ? 'POST' : 'GET', url: `/api/${path}`, headers: { cookie: cookieFor(login) }, body: post ? { repo: 'o/r', branch: 'main', spec } : undefined }, res);
  } finally { console.log = log; console.error = error; globalThis.fetch = realFetch; }
  return { ...out, logs, dispatches: sent.filter((x) => x.url.includes('/dispatches')) };
}

test.beforeEach(() => {
  globalThis.__wbStore.clear();
  globalThis.__wbKvDown = null;
  process.env.SESSION_SECRET = SECRET;
  process.env.WB_NATIVE_BUILDS_ENABLED = '1';
  process.env.WB_NATIVE_ALLOWED_LOGINS = 'Alice, bob';
});

test('an allowed login (any case) starts a build', async () => {
  const r = await call('alice');
  assert.equal(r.status, 200);
  assert.equal(r.dispatches.length, 1);
});

test('a login outside the list, or an empty list, gets NATIVE_DISABLED', async () => {
  for (const [login, list] of [['mallory', 'alice'], ['alice', '']]) {
    process.env.WB_NATIVE_ALLOWED_LOGINS = list;
    const r = await call(login);
    assert.equal(r.body.code, 'NATIVE_DISABLED');
    assert.equal(r.dispatches.length, 0);
  }
});

test('the env variable is read on every request', async () => {
  assert.equal((await call('bob')).status, 200);
  process.env.WB_NATIVE_BUILDS_ENABLED = '0';
  const r = await call('bob');
  assert.equal(r.body.code, 'NATIVE_DISABLED');
  assert.match(r.body.error, /maintenance/);
  delete process.env.WB_NATIVE_BUILDS_ENABLED;
  assert.equal((await call('bob')).body.code, 'NATIVE_DISABLED');
});

test('the stored kill flag stops builds with the env still on, and an unreadable flag fails closed', async () => {
  globalThis.__wbStore.set(NATIVE_KILL_KEY, '1');
  assert.equal((await call('bob')).body.code, 'NATIVE_DISABLED');
  const me = await call('bob', { path: 'me' });
  assert.deepEqual([me.body.nativeBuilds, me.body.nativeMaintenance], [false, true]);
  globalThis.__wbStore.delete(NATIVE_KILL_KEY);
  assert.equal((await call('bob')).status, 200);
  globalThis.__wbKvDown = NATIVE_KILL_KEY;
  assert.equal((await call('bob')).body.code, 'NATIVE_DISABLED');
});

test('logs carry login, spec hash and result, never spec content', async () => {
  const badId = { ...SPEC, packageId: 'com.android.app' };
  const cases = [['alice', SPEC, 'dispatched'], ['mallory', SPEC, 'not_allowed'], ['alice', badId, 'failed:BAD_NATIVE_SPEC']];
  for (const [login, spec, result] of cases) {
    const { logs } = await call(login, { spec });
    const line = logs.find((l) => l.startsWith('[WyBuild native build]'));
    assert.deepEqual(JSON.parse(line.slice(line.indexOf('{'))), { login, specHash: specHash(spec), result });
    assert.doesNotMatch(logs.join('\n'), /Private|secretapp|hidden/);
  }
});

test('names the generator cannot compile are rejected before a build starts', async () => {
  for (const spec of [{ ...SPEC, packageId: 'com.google.app' }, { ...SPEC, outputDirectory: '../outside' }]) {
    const r = await call('alice', { spec });
    assert.equal(r.body.code, 'BAD_NATIVE_SPEC');
    assert.equal(r.dispatches.length, 0);
  }
});
