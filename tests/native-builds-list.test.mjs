// Native runs in the Builds list, and TWA detail / diagnosis / signing / release left as they were.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { register } from 'node:module';

globalThis.__wbStore = new Map();
register('./helpers/native-stubs.mjs', import.meta.url);
const { default: handler } = await import('../api/index.js');

process.env.SESSION_SECRET = 'test-only-session-secret-value';
const iv = crypto.randomBytes(12);
const c = crypto.createCipheriv('aes-256-gcm', crypto.createHash('sha256').update(process.env.SESSION_SECRET).digest(), iv);
const ct = Buffer.concat([c.update(JSON.stringify({ login: 'alice', token: 'fake', exp: Date.now() + 600_000 })), c.final()]);
const cookie = `wb_session=${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url')}`;

const run = (id, file, at) => ({
  id, path: `.github/workflows/${file}`, status: 'completed', conclusion: id > 2 ? 'failure' : 'success',
  run_started_at: at, updated_at: at, head_branch: 'main', head_sha: 'abcdef1234', triggering_actor: { login: 'alice' },
});
const TWA = 'wybuild-twa.yml', NAT = 'wybuild-native.yml';
const RUNS = { 1: run(1, TWA, '2026-12-01T00:00:00Z'), 2: run(2, NAT, '2026-12-02T00:00:00Z'), 3: run(3, TWA, '2026-12-03T00:00:00Z'), 4: run(4, NAT, '2026-12-04T00:00:00Z') };
const art = (id, name) => ({ id, name, size_in_bytes: 1048576, workflow_run: { id: 1, head_sha: 'abcdef1234', head_branch: 'main' } });
const ARTS = {
  1: [art(11, 'wb-twa-app'), art(12, 'wb-unsigned-x')],
  2: [art(21, 'wb-native-apk'), art(22, 'wb-native-aab'), art(23, 'wb-native-reports')],
};

async function github(url) {
  const u = new URL(url);
  if (u.hostname === 'storage.test') return new Response('zip');
  const p = u.pathname.replace('/repos/o/r', '');
  let m;
  if ((m = /workflows\/([^/]+)\/runs$/.exec(p))) return Response.json({ workflow_runs: Object.values(RUNS).filter((r) => r.path.endsWith(m[1])) });
  if ((m = /actions\/runs\/(\d+)$/.exec(p))) return Response.json(RUNS[m[1]]);
  if ((m = /actions\/runs\/(\d+)\/jobs$/.exec(p))) return Response.json({ jobs: [{ id: +m[1], status: 'completed', steps: [{ number: 1, name: 'Build', status: 'completed', conclusion: RUNS[m[1]].conclusion }] }] });
  if (/actions\/jobs\/\d+\/logs$/.test(p)) return new Response('Keystore was tampered with, or password was incorrect');
  if ((m = /actions\/runs\/(\d+)\/artifacts$/.exec(p))) return Response.json({ artifacts: ARTS[m[1]] || [] });
  if ((m = /actions\/artifacts\/(\d+)\/zip$/.exec(p))) return new Response(null, { status: 302, headers: { location: `https://storage.test/${m[1]}.zip` } });
  if ((m = /actions\/artifacts\/(\d+)$/.exec(p))) return Response.json(Object.values(ARTS).flat().find((a) => a.id === +m[1]));
  if (p === '') return Response.json({ name: 'r', default_branch: 'main', permissions: { push: true } });
  return new Response('{}', { status: 404 });
}

async function call(url, body) {
  const out = {}, real = globalThis.fetch, { log, warn, error } = console;
  globalThis.fetch = github;
  console.log = console.warn = console.error = () => {};
  const res = { setHeader() {}, end(s) { out.body = JSON.parse(s); }, set statusCode(v) { out.status = v; }, get statusCode() { return out.status; } };
  try { await handler({ method: body ? 'POST' : 'GET', url: `/api/${url}`, headers: { cookie }, body }, res); }
  finally { globalThis.fetch = real; Object.assign(console, { log, warn, error }); }
  return out;
}
const detail = async (id) => (await call(`run?repo=o/r&id=${id}`)).body.build;

test('list holds both kinds, newest first', async () => {
  const { body } = await call('runs?repos=o/r');
  assert.deepEqual(body.builds.map((b) => [b.id, b.kind]), [['4', 'native'], ['3', 'twa'], ['2', 'native'], ['1', 'twa']]);
});

test('TWA detail: same kind and artifacts, hand-off artifact still hidden', async () => {
  const b = await detail(1);
  assert.equal(b.kind, 'twa');
  assert.deepEqual(b.artifacts.map((a) => [a.name, a.type]), [['wb-twa-app.zip', 'bundle']]);
});

test('TWA signing: signed artifact is still appended', async () => {
  globalThis.__wbStore.set('wb:sign:o/r:1', { state: 'signed', artifactId: 99, artifactName: 'wb-signed-1' });
  const b = await detail(1);
  assert.equal(b.signing.state, 'signed');
  assert.ok(b.artifacts.some((a) => a.id === 99));
});

test('TWA diagnostics: rule match unchanged', async () => {
  const b = await detail(3);
  assert.equal(b.errorDiagnosis.category, 'keystore');
});

test('TWA release preparation still works', async () => {
  globalThis.__wbZip = [{ name: 'com.a.b_1.0_1.apk', async: async () => Buffer.from('x') }];
  const r = await call('release/prepare?repo=o/r&artifactId=11');
  assert.equal(r.status, 200);
  assert.equal(r.body.tag, 'v1.0');
});

test('native detail: APK and AAB only, no TWA signing or diagnosis rules', async () => {
  globalThis.__wbStore.set('wb:sign:o/r:2', { state: 'signed', artifactId: 98 });
  const b = await detail(2);
  assert.equal(b.kind, 'native');
  assert.equal(b.twa, undefined);
  assert.equal(b.signing, undefined);
  assert.deepEqual(b.artifacts.map((a) => [a.id, a.type]), [[21, 'apk'], [22, 'aab']]);
  assert.equal((await detail(4)).errorDiagnosis.category, 'gradle');
});

test('native release is refused', async () => {
  const r = await call('release/prepare?repo=o/r&artifactId=21');
  assert.equal(r.body.code, 'NATIVE_UNSUPPORTED');
});

test('both native downloads work through mode=link', async () => {
  for (const id of [21, 22]) {
    const r = await call(`artifact?repo=o/r&id=${id}&mode=link`);
    assert.equal(r.body.url, `https://storage.test/${id}.zip`);
  }
});

test('native log diagnosis is refused', async () => {
  const r = await call('automation/diagnose', { repo: 'o/r', runId: '4' });
  assert.equal(r.status === 200, false);
});
