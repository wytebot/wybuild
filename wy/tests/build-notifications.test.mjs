import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('workflow posts an authenticated build-finished callback even after a failed job', () => {
  const workflow = read('../workflow/wybuild-twa.yml');
  assert.match(workflow, /name: Notify registered devices when the build finishes[\s\S]*?if: \$\{\{ always\(\) \}\}/);
  assert.match(workflow, /WB_CONCLUSION: \$\{\{ job\.status \}\}/);
  assert.match(workflow, /\/api\/build\/notify/);
  assert.match(workflow, /runAttempt:\$att, conclusion:\$conclusion/);
});

test('API validates the exact build ticket and sends deduplicated FCM notifications', () => {
  const api = read('../api/index.js');
  assert.match(api, /path === 'build\/notify'/);
  assert.match(api, /ticketRunBinding\(b\)/);
  assert.match(api, /wb:push:build-notified:/);
  assert.match(api, /sendEachForMulticast/);
  assert.match(api, /channelId: 'wybuild-builds'/);
  assert.match(api, /notifyTab=\$\{tab\}/);
});

test('notification tap listener attaches before auth and deep-links into the exact build', () => {
  const app = read('../src/App.tsx');
  assert.match(app, /const NativePushActionRouter/);
  assert.match(app, /<NativePushActionRouter \/>/);
  assert.match(app, /window\.location\.assign\(`\$\{target\.pathname\}\$\{target\.search\}\$\{target\.hash\}`\)/);
  assert.match(app, /notifyRepo/);
  assert.match(app, /setActiveBuildId\(match\.id\)/);
});

test('Firebase config enables native push only for WyBuild package ids and documents both Firebase credentials', () => {
  const workflow = read('../workflow/wybuild-twa.yml');
  const docs = read('../BUILD-NOTIFICATIONS.md');
  assert.match(workflow, /ownPackages\.includes\(String\(cfg\.packageId \|\| ''\)\) && hasFirebase/);
  assert.match(workflow, /GOOGLE_SERVICES_JSON_BASE64/);
  assert.match(docs, /FIREBASE_SERVICE_ACCOUNT_JSON/);
  assert.match(docs, /GOOGLE_SERVICES_JSON_BASE64/);
});
