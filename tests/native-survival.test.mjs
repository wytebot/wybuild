import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCompatibility } from '../workflow/wybuild/compat-analyzer.mjs';
import { consumeHandoff, pkceChallenge, handoffKey } from '../api/native-handoff.mjs';

function memoryKv() {
  const data = new Map();
  return { data, async get(k) { return data.get(k) ?? null; }, async set(k,v,opts={}) { if(opts.nx && data.has(k)) return null; data.set(k,v); return 'OK'; }, async del(k) { return data.delete(k) ? 1 : 0; } };
}
const verifier = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const code = 'abcdefghijklmnopqrstuvwxyz_0123456789-ABCDEFGHIJKLMNOPQRSTUVWXYZ';

test('PKCE handoff accepts matching verifier once', async () => {
  const kv=memoryKv(); await kv.set(handoffKey(code), {challenge:pkceChallenge(verifier),session:{login:'tester'},createdAt:1000});
  const rec=await consumeHandoff({kv,code,verifier,now:2000}); assert.equal(rec.session.login,'tester');
  await assert.rejects(()=>consumeHandoff({kv,code,verifier,now:2100}), e=>e.code==='HANDOFF_EXPIRED' || e.code==='HANDOFF_REPLAY');
});
test('PKCE handoff rejects mismatched verifier without consuming code', async () => {
  const kv=memoryKv(); await kv.set(handoffKey(code), {challenge:pkceChallenge(verifier),session:{login:'tester'},createdAt:1000});
  await assert.rejects(()=>consumeHandoff({kv,code,verifier:verifier.slice(1)+'x',now:2000}), e=>e.code==='HANDOFF_PKCE_MISMATCH');
  assert.ok(await kv.get(handoffKey(code)));
});
test('PKCE handoff rejects expired code', async () => {
  const kv=memoryKv(); await kv.set(handoffKey(code), {challenge:pkceChallenge(verifier),session:{login:'tester'},createdAt:1000});
  await assert.rejects(()=>consumeHandoff({kv,code,verifier,now:121001}), e=>e.code==='HANDOFF_EXPIRED');
});
test('compatibility analyzer reports blocking relative API and popup OAuth with file and line', () => {
  const report=analyzeCompatibility([{path:'src/main.tsx',content:"fetch('/api/users');\nconst x = signInWithPopup(auth, provider);"}]);
  assert.equal(report.summary.status,'red'); assert.ok(report.findings.some(f=>f.id==='same-origin-api'&&f.file==='src/main.tsx'&&f.line===1)); assert.ok(report.findings.some(f=>f.id==='oauth-popup'&&f.line===2));
});

test('Capacitor finalizer keeps a working MainActivity matcher and share-target insertion', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../.github/wybuild/capacitor-finalize.py', import.meta.url), 'utf8');
  assert.ok(source.includes("re.search(r'<activity\\b(?=[^>]*android:name=\"[^\"]*MainActivity\")[^>]*>', manifest_text)"));
  assert.ok(!source.includes("r'<activity\\\\b"), 'the matcher must not be over-escaped');
  const mock = '<manifest><application><activity android:name="com.example.MainActivity"></activity></application></manifest>';
  const activity = /<activity\b(?=[^>]*android:name="[^"]*MainActivity")[^>]*>/;
  assert.ok(activity.test(mock), 'mock MainActivity should match');
  const patched = mock.replace(activity, '$&\n<intent-filter><action android:name="android.intent.action.SEND"/><category android:name="android.intent.category.DEFAULT"/><data android:mimeType="text/plain"/></intent-filter>');
  assert.match(patched, /android\.intent\.action\.SEND/);
});

test('Capacitor APK gate enforces 16 KB alignment for all packaged libraries at target SDK 35+', async () => {
  const fs = await import('node:fs');
  const workflow = fs.readFileSync(new URL('../workflow/wybuild-twa.yml', import.meta.url), 'utf8');
  assert.match(workflow, /native_entries = sorted\(n for n in names if n\.startswith\('lib\/'\) and n\.endswith\('\.so'\)\)/);
  assert.match(workflow, /target_sdk >= 35 and not allow_override/);
  assert.match(workflow, /allow16kPageSizeOverride===true/);
  assert.match(workflow, /Could not determine targetSdkVersion/);
});

test('workflow templates and server version marker are aligned at v55', async () => {
  const fs = await import('node:fs');
  const api = fs.readFileSync(new URL('../api/index.js', import.meta.url), 'utf8');
  const live = fs.readFileSync(new URL('../.github/workflows/wybuild-twa.yml', import.meta.url), 'utf8');
  const template = fs.readFileSync(new URL('../workflow/wybuild-twa.yml', import.meta.url), 'utf8');
  assert.match(api, /const TWA_WORKFLOW_VERSION = 59;/);
  assert.match(live, /wybuild-twa-workflow-version: 59/);
  assert.match(template, /wybuild-twa-workflow-version: 59/);
  assert.equal(live.replaceAll('https://wybuild-black.vercel.app', '__WYBUILD_APP_URL__'), template);
});


test('PKCE handoff allows only one concurrent exchange', async () => {
  const kv = memoryKv();
  await kv.set(handoffKey(code), { challenge: pkceChallenge(verifier), session: { login: 'tester' }, createdAt: 1000 });
  const results = await Promise.allSettled([
    consumeHandoff({ kv, code, verifier, now: 2000 }),
    consumeHandoff({ kv, code, verifier, now: 2000 }),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter(r => r.status === 'rejected').length, 1);
});


test('native bearer origin relaxation requires a valid active session and no session cookie', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../api/index.js', import.meta.url), 'utf8');
  assert.match(source, /const hasSessionCookie = !!parseCookies\(req\)\[SESSION_COOKIE\]/);
  assert.match(source, /native\?\.aud === 'native' && native\.jti && Number\(native\.exp\) > Date\.now\(\)/);
  assert.match(source, /kv\.get\(`wb:native-session:\$\{native\.jti\}`\)/);
  assert.match(source, /bearerRequest = !revoked && !!active/);
});

test('native fetch wrapper preserves Request semantics when rewriting API URLs', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../.github/wybuild/capacitor-bridge.entry.js', import.meta.url), 'utf8');
  assert.match(source, /new Request\(rewritten, input\)/);
  assert.match(source, /originalFetch\(requestInput, nextInit\)/);
  assert.match(source, /wybuild-native-auth/);
  assert.match(source, /wybuild-native-billing/);
});

test('bundled WebView cannot be stranded on a same-origin /api path', async () => {
  const fs = await import('node:fs'); const vm = await import('node:vm');
  const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  assert.match(read('vite.config.ts'), /base:\s*'\/'/, 'assets must be root-absolute');
  for (const d of ['.github/wybuild', 'workflow/wybuild']) {
    const diag = read(d + '/android-startup-diagnostics.js');
    const run = (pathname) => {
      const calls = []; const win = { addEventListener() {}, setTimeout() {} };
      const ctx = { window: win, location: { pathname, origin: 'https://localhost', replace: (u) => calls.push(u) }, document: { addEventListener() {}, getElementById() { return null; } }, navigator: { userAgent: 't' }, localStorage: { setItem() {} }, sessionStorage: { getItem() {}, setItem() {} }, console, Date, Array, String, Number, URL };
      vm.runInNewContext(diag, ctx); return { calls, installed: win.__WYBUILD_STARTUP_DIAGNOSTICS__ === true };
    };
    assert.deepEqual(run('/api/auth/login').calls, ['/'], d + ' must leave /api paths immediately');
    assert.deepEqual(run('/api').calls, ['/']);
    assert.deepEqual(run('/apiary').calls, [], '/apiary is not an API path');
    assert.deepEqual(run('/').calls, []);
    assert.ok(run('/').installed);
  }
  const bridge = read('.github/wybuild/capacitor-bridge.entry.js');
  assert.equal(bridge, read('workflow/wybuild/capacitor-bridge.entry.js'));
  assert.match(bridge, /isApiPath\(u\.pathname\)/);
});

test('APK verification gate rejects relative or missing packaged assets', async () => {
  const fs = await import('node:fs');
  const wf = fs.readFileSync(new URL('../.github/workflows/wybuild-twa.yml', import.meta.url), 'utf8');
  assert.match(wf, /references a relative asset/);
  assert.match(wf, /does not contain it/);
  assert.match(wf, /loads no JavaScript/);
});

test('push registration is refused (not crashed) when no Firebase config was packaged', async () => {
  const fs = await import('node:fs');
  const bridge = fs.readFileSync(new URL('../.github/wybuild/capacitor-bridge.entry.js', import.meta.url), 'utf8');
  const gate = bridge.indexOf('runtimeConfig.firebaseConfigured !== true');
  assert.ok(gate > 0 && gate < bridge.indexOf('PushNotifications.register()'), 'gate must precede the native register call');
  for (const f of ['.github/workflows/wybuild-twa.yml', 'workflow/wybuild-twa.yml']) assert.match(fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8'), /firebaseConfigured:/);
});


test('native download bridge uses public Downloads through scoped Android APIs', async () => {
  const fs = await import('node:fs');
  const bridge = fs.readFileSync(new URL('../.github/wybuild/capacitor-bridge.entry.js', import.meta.url), 'utf8');
  const finalizer = fs.readFileSync(new URL('../.github/wybuild/capacitor-finalize.py', import.meta.url), 'utf8');
  const app = fs.readFileSync(new URL('../src/services/nativeFiles.ts', import.meta.url), 'utf8');
  assert.match(bridge, /WyBuildDownloadsPlugin\.enqueue/);
  assert.match(bridge, /WyBuildDownloadsPlugin\.status/);
  assert.match(bridge, /WyBuildDownloadsPlugin\.saveBase64/);
  assert.match(finalizer, /DownloadManager\.Request\.VISIBILITY_VISIBLE_NOTIFY_COMPLETED/);
  assert.match(finalizer, /MediaStore\.Downloads\.EXTERNAL_CONTENT_URI/);
  assert.match(finalizer, /public void saveBase64/);
  assert.match(finalizer, /Environment\.DIRECTORY_DOWNLOADS/);
  assert.match(finalizer, /registerPlugin\(WyBuildDownloadsPlugin\.class\)/);
  assert.doesNotMatch(finalizer, /android\.permission\.MANAGE_EXTERNAL_STORAGE/);
  assert.match(app, /Builds\/Installers/);
  assert.match(app, /Downloads/);
});

test('welcome flow and actionable build evidence are wired', async () => {
  const fs = await import('node:fs');
  const app = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const welcome = fs.readFileSync(new URL('../src/components/WelcomeScreen.tsx', import.meta.url), 'utf8');
  const api = fs.readFileSync(new URL('../api/index.js', import.meta.url), 'utf8');
  assert.match(app, /<WelcomeScreen onStart=/);
  assert.match(app, /Native back handling could not be attached/);
  assert.match(welcome, /Start/);
  assert.match(api, /First actionable log evidence/);
  assert.match(api, /evidenceLineNumber/);
  assert.match(api, /vite_missing_script/);
});


test('native login deduplicates the same one-time callback delivered by Capacitor launch and appUrlOpen', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../src/services/useNativeGithubLogin.ts', import.meta.url), 'utf8');
  assert.match(source, /handledCodes = useRef<Set<string>>\(new Set\(\)\)/);
  assert.match(source, /if \(handledCodes\.current\.has\(code\)\) return Promise\.resolve\(false\)/);
  assert.match(source, /handledCodes\.current\.add\(code\)/);
  assert.match(source, /That one-time code was already used/);
});
