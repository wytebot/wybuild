// A native download hands over the .apk or .aab itself, not GitHub's zip.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Writable } from 'node:stream';
import { register } from 'node:module';

globalThis.__wbStore = new Map();
register('./helpers/native-stubs.mjs', import.meta.url);
const { default: handler } = await import('../api/index.js');

process.env.SESSION_SECRET = 'test-only-session-secret-value';
const iv = crypto.randomBytes(12);
const c = crypto.createCipheriv('aes-256-gcm', crypto.createHash('sha256').update(process.env.SESSION_SECRET).digest(), iv);
const ct = Buffer.concat([c.update(JSON.stringify({ login: 'alice', token: 'gh-secret-token', exp: Date.now() + 600_000 })), c.final()]);
const cookie = `wb_session=${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url')}`;
const NAMES = { 21: 'wb-native-apk', 22: 'wb-native-aab', 11: 'wb-twa-app' };
const entry = (name) => ({ name, async: async () => Buffer.from(`bytes of ${name}`) });

async function github(url) {
  const u = new URL(url);
  if (u.hostname === 'storage.test') { globalThis.__wbZip = [entry(u.pathname.includes('21') ? 'app-release.apk' : 'app-release.aab')]; return new Response('zip'); }
  const zip = /artifacts\/(\d+)\/zip$/.exec(u.pathname);
  if (zip) return new Response(null, { status: 302, headers: { location: `https://storage.test/${zip[1]}.zip` } });
  const meta = /artifacts\/(\d+)$/.exec(u.pathname);
  return meta ? Response.json({ name: NAMES[meta[1]], size_in_bytes: 10 }) : new Response('{}', { status: 404 });
}

async function call(url, headers = {}) {
  const chunks = [], head = {};
  const res = new Writable({ write(chunk, _e, cb) { chunks.push(chunk); cb(); } });
  res.setHeader = (k, v) => { head[k.toLowerCase()] = v; };
  const real = globalThis.fetch;
  globalThis.fetch = github;
  const done = new Promise((r) => res.on('finish', r));
  try { await handler({ method: 'GET', url, headers }, res); await done; }
  finally { globalThis.fetch = real; }
  const body = Buffer.concat(chunks).toString();
  return { status: res.statusCode, head, body, json: () => JSON.parse(body) };
}
const link = async (id) => (await call(`/api/artifact?repo=o/r&id=${id}&extract=1&mode=link`, { cookie })).json();

for (const [id, ext] of [[21, 'apk'], [22, 'aab']]) {
  test(`${ext}: the link serves the bare file without a session`, async () => {
    const { url, filename } = await link(id);
    assert.ok(filename.endsWith(`-unsigned.${ext}`));
    const u = new URL(url);
    const r = await call(u.pathname + u.search);
    assert.equal(r.status, 200);
    assert.equal(r.body, `bytes of app-release.${ext}`);
    assert.ok(r.head['content-disposition'].endsWith(`.${ext}"`));
  });
}

test('the link holds no token, and unknown or expired tickets are refused', async () => {
  const { url } = await link(21);
  assert.doesNotMatch(url + JSON.stringify([...globalThis.__wbStore]), /gh-secret-token/);
  globalThis.__wbStore.clear();
  for (const t of [new URL(url).searchParams.get('t'), 'nope']) {
    assert.equal((await call(`/api/native/download?t=${t}`)).json().code, 'LINK_EXPIRED');
  }
});

test('making a link needs a session and a native artifact', async () => {
  assert.equal((await call('/api/artifact?repo=o/r&id=21&extract=1&mode=link')).status, 401);
  assert.equal((await link(11)).code, 'NOT_NATIVE_ARTIFACT');
});
