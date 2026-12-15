import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const view = fs.readFileSync(new URL('../src/components/twa/TwaView.tsx', import.meta.url), 'utf8');
const panel = fs.readFileSync(new URL('../src/components/native/NativeBuildPanel.tsx', import.meta.url), 'utf8');
const api = fs.readFileSync(new URL('../src/services/api.ts', import.meta.url), 'utf8');
const workflow = fs.readFileSync(new URL('../workflow/wybuild-native.yml', import.meta.url), 'utf8');
test('Android workflow selector exposes Capacitor, TWA and web-to-APK native Android', () => {
  assert.match(view, /useState<'capacitor' \| 'twa' \| 'native'>\('capacitor'\)/);
  assert.match(view, /<span className="block text-sm font-semibold">Capacitor<\/span>/);
  assert.match(view, /<span className="block text-sm font-semibold">TWA<\/span>/);
  assert.match(view, /<span className="block text-sm font-semibold">Native Android<\/span>/);
  assert.match(view, /Existing web repo → signed APK\/AAB/);
});
test('native panel only accepts web build configuration, not Kotlin screen definitions', () => {
  assert.match(panel, /buildCommand/); assert.match(panel, /outputDirectory/);
  assert.match(panel, /No Kotlin screens or source-code rewrite required/);
  assert.doesNotMatch(panel, /NativeScreen|addScreen|counter|Jetpack Compose/);
});
test('native workflow builds a static web project and packages its index.html into Android assets', () => {
  assert.match(workflow, /Build web application/); assert.match(workflow, /index\.html/);
  assert.match(workflow, /app\/src\/main\/assets\/www/); assert.match(workflow, /WebView/);
  assert.match(workflow, /assembleRelease :app:bundleRelease/);
});
test('native API remains the dispatch contract and app spec is web-build metadata', () => {
  assert.match(api, /export interface NativeAppSpec/);
  assert.match(api, /buildCommand: string; outputDirectory: string/);
  assert.match(api, /nativeBuild: \(repo: string, branch: string, spec: NativeAppSpec\)/);
});
