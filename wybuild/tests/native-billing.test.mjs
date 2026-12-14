import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const api = read('api/index.js');
const workflow = read('workflow/wybuild-native.yml');
const panel = read('src/components/native/NativeBuildPanel.tsx');

// Extract the native/build route body so assertions only look at that route.
const routeStart = api.indexOf("if (path === 'native/build' && post)");
const routeEnd = api.indexOf("if (path === 'twa/inspect' && post)");
const route = routeStart > 0 && routeEnd > routeStart ? api.slice(routeStart, routeEnd) : '';

test('native build route exists and is off unless the flag is set', () => {
  assert.ok(route.length > 0, 'native/build route is missing');
  assert.match(route, /WB_NATIVE_BUILDS_ENABLED/);
  assert.match(route, /NATIVE_DISABLED/);
});

test('native build reserves quota and concurrency before dispatch, like the TWA route', () => {
  assert.match(route, /await reserveBuildSlot\(session, repo\)/);
  assert.match(route, /await issueBuildTicket\(session, repo, branch, 'repo', reservation\.free\)/);
  assert.ok(route.indexOf('reserveBuildSlot') < route.indexOf('dispatches'), 'reservation must happen before dispatch');
});

test('every failure before the run starts releases the reservation', () => {
  assert.match(route, /const releaseReservation = async \(\) =>/);
  assert.match(route, /kv\.del\(`wb:ticket:\$\{ticketHash\(wbTicket\)\}`\)/);
  assert.match(route, /kv\.decr\(reservation\.inflightKey\)/);
  assert.match(route, /kv\.decr\(reservation\.pendingKey\)/);
  // dispatch throwing and a non-204 answer both release
  const releases = route.match(/await releaseReservation\(\);/g) || [];
  assert.ok(releases.length >= 2, `expected release on both failure paths, found ${releases.length}`);
});

test('the run receives the one-time ticket, so its authorize step counts free builds', () => {
  assert.match(route, /inputs: \{ wb_ticket: wbTicket, spec: JSON\.stringify\(spec\) \}/);
});

test('the TODO about billing is gone', () => {
  assert.doesNotMatch(route, /TODO/);
});

test('native workflow authorizes with WyBuild before doing any work', () => {
  assert.match(workflow, /wb_ticket:/);
  assert.match(workflow, /Authorize with WyBuild/);
  assert.match(workflow, /\/api\/build\/authorize/);
  const authIndex = workflow.indexOf('Authorize with WyBuild');
  const checkoutIndex = workflow.indexOf('Fetch the native template');
  assert.ok(authIndex > 0 && authIndex < checkoutIndex, 'authorize must run before the template is fetched');
});

test('native workflow carries the app URL placeholder that install replaces', () => {
  assert.match(workflow, /__WYBUILD_APP_URL__/);
});

test('native kind is registered and install/status accept it', () => {
  assert.match(api, /const kindOf = \(v\) => \(v === 'native' \? 'native' : 'twa'\);/);
  assert.match(api, /native: \{\s*file: NATIVE_WORKFLOW_FILE/);
  assert.match(api, /\['twa', 'native'\]\.includes\(bodyOf\(req\)\.kind\)/);
  assert.match(api, /wybuild\(\?:-twa\|-native\)\?-workflow-version/);
  assert.match(api, /req, kindOf\(query\.kind\)\)\s*: \['version'\]/);
});

test('TWA signing setup is not run for native installs', () => {
  assert.match(api, /if \(kindOf\(kind\) === 'twa'\) \{\s*try \{ await prepareSigning/);
});

test('native panel uses the app Select, not a browser-drawn select', () => {
  assert.doesNotMatch(panel, /<select\b/);
  assert.match(panel, /import \{ Select \} from '\.\.\/ui\/Select'/);
});

test('native panel can install and check the native workflow', () => {
  assert.match(panel, /api\.installWorkflow\(repo, branch, 'native'\)/);
  assert.match(panel, /api\.workflow\(repo, branch, 'native'\)/);
  assert.match(panel, /Install native workflow/);
});

test('BuildKind includes native', () => {
  assert.match(read('src/types/index.ts'), /BuildKind = 'flutter' \| 'twa' \| 'native'/);
});

const twaView = read('src/components/twa/TwaView.tsx');
const meRoute = api.slice(api.indexOf("if (path === 'me' && m === 'GET')"), api.indexOf("if (path === 'me' && m === 'GET')") + 3000);

test('me reports whether native builds are enabled', () => {
  assert.match(meRoute, /nativeGate\(\{ enabled: String\(env\('WB_NATIVE_BUILDS_ENABLED'\) \|\| ''\) === '1'/);
  assert.match(meRoute, /nativeBuilds: native\.ok/);
});

test('Web to Android shows the native option only when the server enables it', () => {
  assert.match(twaView, /setNativeOn\(!!r\.nativeBuilds\)/);
  assert.match(twaView, /const nativeTab = nativeOn \|\| nativePaused;/);
  assert.match(twaView, /const modeToggle = nativeTab \?/);
  assert.match(twaView, /<NativeBuildPanel paused=\{nativePaused\} repo=\{repo\}/);
});

test('native workflow uploads the APK and AAB as separate artifacts', () => {
  const wf = read('workflow/wybuild-native.yml');
  assert.match(wf, /name: wb-native-apk/);
  assert.match(wf, /name: wb-native-aab/);
});
