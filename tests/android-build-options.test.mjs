import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('v55 build options are exposed, validated server-side, and reach the workflow', () => {
  const api = read('../api/index.js');
  const ui = read('../src/components/twa/TwaView.tsx');
  const types = read('../src/types/index.ts');
  const workflow = read('../workflow/wybuild-twa.yml');
  assert.match(api, /allowedAbis = new Set\(\['arm64-v8a', 'armeabi-v7a', 'x86_64'\]\)/);
  assert.match(api, /BAD_ANDROID_ABI/);
  assert.match(api, /BAD_ANDROID_VARIANT/);
  for (const key of ['minifyEnabled','shrinkResources','debugVariant','qualityGates','emulatorSmokeTest','allow16kPageSizeOverride','allowLoopbackCleartext']) {
    assert.ok(api.includes(key), `server must validate ${key}`);
    assert.ok(types.includes(`${key}?`), `type must expose ${key}`);
  }
  assert.match(ui, /Android build quality/);
  assert.match(ui, /Android product flavor \/ variant/);
  assert.match(ui, /Privacy policy URL/);
  assert.match(api, /privacyPolicyUrl/);
  assert.match(workflow, /android-quality-gates\.py/);
  assert.match(workflow, /reactivecircus\/android-emulator-runner@v2/);
  assert.match(workflow, /assemble\$\{BUILD_TASK_SUFFIX\}/);
});

test('workflow registry installs the Android quality helper and v55 templates are synchronized', () => {
  const api = read('../api/index.js');
  const template = read('../workflow/wybuild-twa.yml');
  const installed = read('../.github/workflows/wybuild-twa.yml');
  assert.match(api, /TWA_WORKFLOW_VERSION = 57/);
  assert.match(api, /android-quality-gates\.py/);
  assert.match(template, /wybuild-twa-workflow-version: 57/);
  assert.equal(template.replaceAll('__WYBUILD_APP_URL__', 'https://wybuild-black.vercel.app'), installed);
});
