// Cross-layer alignment: UI catalogue <-> API validation <-> workflow guard <-> Capacitor/native engines <-> permissions.
// Each layer used to be tested only on its own, which let them drift apart (see NATIVE-ALIGNMENT-AUDIT.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const exists = (p) => fs.existsSync(new URL(`../${p}`, import.meta.url));
const list = (src, re) => { const m = re.exec(src); assert.ok(m, `pattern not found: ${re}`); return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort(); };

const api = read('api/index.js');
const ui = read('src/components/twa/TwaView.tsx');
const bridge = read('workflow/wybuild/capacitor-bridge.entry.js');
const autowire = read('workflow/wybuild/wybuild-autowire.js');
const finalizer = read('workflow/wybuild/capacitor-finalize.py');
const gates = read('workflow/wybuild/android-quality-gates.py');
const workflows = { template: read('workflow/wybuild-twa.yml'), installed: read('.github/workflows/wybuild-twa.yml') };

const apiOptIn = list(api, /const NATIVE_OPTIN = \[([^\]]+)\]/);
const apiCapOnly = list(api, /const CAPACITOR_ONLY_FEATURES = new Set\(\[([^\]]+)\]/);
const uiCapOnly = list(ui, /const CAPACITOR_ONLY_NATIVE_FEATURES = new Set\(\[([^\]]+)\]/);
const uiOptIn = (() => { const a = ui.indexOf('const NATIVE_OPT_IN = ['); const b = ui.indexOf('] as const;', a); return [...ui.slice(a, b).matchAll(/id: '(\w+)'/g)].map((m) => m[1]).sort(); })();

test('standalone builds are Capacitor-only, so every WyBuildNative opt-in is Capacitor-only in the UI, API and workflow guard', () => {
  assert.deepEqual(uiOptIn, apiOptIn, 'UI opt-in catalogue differs from the API allow-list');
  assert.deepEqual(apiCapOnly, apiOptIn, 'API: an opt-in is not marked Capacitor-only (it would skip the source-build preflight)');
  assert.deepEqual(uiCapOnly, apiOptIn, 'UI: an opt-in is not marked Capacitor-only');
  for (const [name, wf] of Object.entries(workflows)) {
    assert.deepEqual(list(wf, /const capacitorOnly = \[([^\]]+)\]/), apiOptIn, `${name} workflow guard differs from the API list`);
  }
});

test('the URL-only WebView shell is unreachable: no source build and not TWA is a hard error, never a silent URL wrapper', () => {
  for (const wf of Object.values(workflows)) {
    assert.match(wf, /WyBuild will not create a standalone APK that simply points at the live website/);
  }
});

// Every opt-in must have a real implementation in the Capacitor engine (not just a checkbox).
const anchors = {
  downloads: [[finalizer, /WyBuildDownloadsPlugin/], [bridge, /WyBuildDownloadsPlugin\.enqueue/], [autowire, /has\('downloads'/]],
  biometric: [[bridge, /biometric: \{/], [finalizer, /android\.permission\.USE_BIOMETRIC/], [workflows.template, /capacitor-biometric-auth/]],
  sharetarget: [[finalizer, /WyBuildShareTargetPlugin/], [bridge, /shareTarget: \{/]],
  reminders: [[finalizer, /'reminders' in/], [autowire, /has\('localnotifications', 'reminders'\)/]],
  googleauth: [[bridge, /auth: \{/], [workflows.template, /@capacitor-firebase\/authentication/]],
  push: [[bridge, /push: \{/], [workflows.template, /@capacitor\/push-notifications/], [workflows.template, /@capacitor-firebase\/messaging/]],
  pulltorefresh: [[bridge, /pullToRefresh: /], [workflows.template, /selected\.has\('pulltorefresh'\)/]],
  swipeback: [[bridge, /swipeBack: /], [autowire, /has\('swipeback'\)/]],
  shareout: [[bridge, /share: \(title, text, url\)/], [autowire, /has\('shareout'\)/]],
  fileaccess: [[bridge, /files: \{/], [autowire, /has\('downloads', 'fileaccess'\)/]],
  networkstatus: [[bridge, /network: \{/], [finalizer, /ACCESS_NETWORK_STATE/], [autowire, /has\('networkstatus'\)/]],
  deviceinfo: [[bridge, /device: \{/], [autowire, /has\('deviceinfo'\)/]],
  haptics: [[bridge, /haptics: \{/], [finalizer, /'haptics' in _selected_features/], [autowire, /has\('haptics'\)/]],
  deeplinks: [[bridge, /deepLinks: \{/], [autowire, /has\('deeplinks'\)/]],
  localnotifications: [[bridge, /notifications: \{/], [finalizer, /'localnotifications', 'push'/], [autowire, /has\('localnotifications'/]],
  playbilling: [[bridge, /playBilling: \{/], [finalizer, /com\.android\.vending\.BILLING/], [workflows.template, /@capgo\/native-purchases/]],
};
test('every opt-in feature has an anchor in the Capacitor engine', () => {
  assert.deepEqual(Object.keys(anchors).sort(), apiOptIn, 'add anchors for new features (or remove stale ones)');
  for (const [feature, checks] of Object.entries(anchors)) {
    for (const [src, re] of checks) assert.match(src, re, `${feature}: missing ${re}`);
  }
});

test('every permission a feature adds is also approved by the APK permission audit (no UNMAPPED_PACKAGED_PERMISSION noise)', () => {
  const allow = /feature_permission_allow = \{([\s\S]*?)\n        \}/.exec(gates)[1];
  for (const [feature, perm] of [['reminders', 'POST_NOTIFICATIONS'], ['localnotifications', 'POST_NOTIFICATIONS'], ['push', 'POST_NOTIFICATIONS'], ['haptics', 'VIBRATE'], ['biometric', 'USE_BIOMETRIC'], ['networkstatus', 'ACCESS_NETWORK_STATE']]) {
    const line = new RegExp(`'${feature}': \\{[^}]*android\\.permission\\.${perm}`).test(allow);
    assert.ok(line, `${feature} adds ${perm} but the APK permission audit does not approve it`);
  }
  assert.match(allow, /'playbilling': \{'com\.android\.vending\.BILLING'\}/);
});

test('the UI permission catalogue only offers permissions the quality gate knows', () => {
  const names = [...ui.matchAll(/permission: '(\w+)'/g)].map((m) => m[1]);
  assert.ok(names.length >= 10);
  for (const n of names) assert.match(gates, new RegExp(`'${n}': \\{'minSdk'`), `${n} is selectable in the UI but has no catalogue entry`);
});

test('tools that only existed in the retired URL-only shell are not advertised as available (two-way check against the bridge)', () => {
  const block = /const NATIVE_NOT_IN_CAPACITOR = \[([\s\S]*?)\] as const;/.exec(ui)[1];
  const listed = [...block.matchAll(/id: '(\w+)'/g)].map((m) => m[1]);
  const bridgeNames = { keepawake: /keepAwake|KeepAwake/, securescreen: /secureScreen|SecureScreen|FLAG_SECURE/, speech: /speech|SpeechRecognition|textToSpeech/i, calendar: /calendar\s*:\s*\{|addToCalendar|addCalendarEvent/, shortcuts: /shortcuts\s*:\s*\{/, rate: /rateApp|openStore|market:\/\//i };
  assert.deepEqual(listed.sort(), Object.keys(bridgeNames).sort());
  for (const id of listed) assert.ok(!bridgeNames[id].test(bridge + autowire), `${id} now exists in the Capacitor bridge: remove it from NATIVE_NOT_IN_CAPACITOR and list it as available`);
  assert.doesNotMatch(ui, /URL-only native shell features|URL-based native shell uses its own bridge/);
  assert.doesNotMatch(read('src/components/help/HowItWorksView.tsx'), /URL-based native shell: used when/);
});

test('the separate native web workflow (wybuild-native.yml) implements exactly the features the UI offers and the API accepts', () => {
  const ids = ['camera', 'microphone', 'files', 'notifications', 'location', 'share', 'haptics', 'biometrics'];
  const apiIds = list(api, /const allowedFeatures = new Set\(\[([^\]]+)\]/);
  const uiIds = list(read('src/components/native/NativeBuildPanel.tsx'), /type Feature = ([^;]+);/);
  assert.deepEqual(apiIds, [...ids].sort());
  assert.deepEqual(uiIds, [...ids].sort());
  const yml = read('workflow/wybuild-native.yml');
  for (const id of ids) assert.match(yml, new RegExp(`(enabled\\("${id}"\\)|'${id}' in features)`), `${id} is selectable but wybuild-native.yml never acts on it`);
  for (const [id, perm] of [['camera', 'CAMERA'], ['microphone', 'RECORD_AUDIO'], ['notifications', 'POST_NOTIFICATIONS'], ['haptics', 'VIBRATE']]) {
    assert.match(yml, new RegExp(`if '${id}' in features: permission\\('android\\.permission\\.${perm}'\\)`), `${id} must add ${perm}`);
  }
  assert.match(yml, /if 'location' in features:[\s\S]{0,120}ACCESS_FINE_LOCATION/);
});

test('helper copies are in sync and no stale duplicate trees ship in the repository', () => {
  const a = fs.readdirSync(new URL('../.github/wybuild/', import.meta.url)).filter((f) => f !== 'wybuild-compat-report.json');
  const b = fs.readdirSync(new URL('../workflow/wybuild/', import.meta.url));
  assert.deepEqual(a.sort(), b.sort());
  for (const f of a) assert.equal(read(`.github/wybuild/${f}`), read(`workflow/wybuild/${f}`), `${f} differs between .github/wybuild and workflow/wybuild`);
  assert.equal(workflows.template.replaceAll('__WYBUILD_APP_URL__', 'https://wybuild-black.vercel.app'), workflows.installed);
  assert.equal(exists('github'), false, 'a stale "github/" copy (no leading dot) exists; the API ships workflow/ and the repo uses .github/');
  assert.equal(exists('pothub-main'), false);
  assert.equal(exists('wybuild-twa.yml'), false, 'a stale root-level wybuild-twa.yml exists; the installable copies are workflow/ (template) and .github/workflows/');
});
