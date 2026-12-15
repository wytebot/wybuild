import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const workflow = read('workflow/wybuild-native.yml');
const panel = read('src/components/native/NativeBuildPanel.tsx');
const api = read('api/index.js');

test('native workflow v5 builds a local web runtime and executes an emulator launch smoke test', () => {
  assert.match(workflow, /wybuild-native-workflow-version:\s*5/);
  assert.match(workflow, /WebViewAssetLoader/);
  assert.match(workflow, /appassets\.androidplatform\.net\/assets\/www\/index\.html/);
  assert.match(workflow, /reactivecircus\/android-emulator-runner/);
  assert.match(workflow, /adb install \.wybuild-out\/app-release\.apk/);
});

test('selected native features are allowlisted by the server and passed into Android generation', () => {
  for (const id of ['camera','microphone','files','notifications','location','share','haptics','biometrics']) {
    assert.ok(api.includes(`'${id}'`), `server allowlist missing ${id}`);
    assert.ok(panel.includes(`'${id}'`), `UI feature missing ${id}`);
  }
  assert.match(api, /nativeFeatures/);
  assert.match(workflow, /\.nativeFeatures \/\/ \[\]/);
});

test('manifest permissions are generated only for selected integrations', () => {
  assert.match(workflow, /if 'camera' in features: permission\('android\.permission\.CAMERA'\)/);
  assert.match(workflow, /if 'microphone' in features: permission\('android\.permission\.RECORD_AUDIO'\)/);
  assert.match(workflow, /if 'location' in features:/);
  assert.match(workflow, /if 'notifications' in features: permission\('android\.permission\.POST_NOTIFICATIONS'\)/);
  assert.match(workflow, /if 'haptics' in features: permission\('android\.permission\.VIBRATE'\)/);
  assert.doesNotMatch(workflow, /MANAGE_EXTERNAL_STORAGE/);
});

test('native Android implementations are present for camera, microphone, files, notifications, location, share, haptics and biometrics', () => {
  for (const needle of [
    'onPermissionRequest(PermissionRequest request)', 'RESOURCE_VIDEO_CAPTURE', 'RESOURCE_AUDIO_CAPTURE',
    'onShowFileChooser', 'params.createIntent()', 'NotificationManager', 'requestSingleUpdate',
    'Intent.ACTION_SEND', 'VibrationEffect.createOneShot', 'BiometricPrompt',
  ]) assert.ok(workflow.includes(needle), `native implementation missing ${needle}`);
});

test('web runtime exposes an app-callable bridge and feature capability report', () => {
  for (const needle of ['window.wybuildNative', 'getInfo:', 'capabilities:', 'getLocation:', 'authenticate:', 'share:', 'notify:', 'vibrate:']) assert.ok(workflow.includes(needle));
  assert.match(workflow, /WebAssembly/);
  assert.match(workflow, /VideoEncoder/);
  assert.match(workflow, /AudioWorkletNode/);
  assert.match(workflow, /navigator\.gpu/);
});

test('workflow documents the bridge contract and runtime limitations', () => {
  const docs = read('NATIVE-WEB-RUNTIME.md');
  assert.match(docs, /window\.wybuildNative/);
  assert.match(docs, /WebGPU/);
  assert.match(docs, /store acceptance is never guaranteed/i);
});
