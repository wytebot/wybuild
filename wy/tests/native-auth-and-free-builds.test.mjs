import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const api = fs.readFileSync(new URL('../api/index.js', import.meta.url), 'utf8');
const apiBase = fs.readFileSync(new URL('../src/services/apiBase.ts', import.meta.url), 'utf8');
const twaView = fs.readFileSync(new URL('../src/components/twa/TwaView.tsx', import.meta.url), 'utf8');

test('native APK uses deployed HTTPS API and server-issued bearer token', () => {
  assert.match(apiBase, /https:\/\/wybuild-black\.vercel\.app/);
  assert.match(apiBase, /Preferences\.get\(\{ key: 'wybuild:nativeAccessToken' \}\)/);
  assert.match(apiBase, /headers\.Authorization = `Bearer \$\{value\}`/);
  assert.match(api, /wb:native-session:\$\{native\.jti\}/);
});

test('builds and automation are not credit gated', () => {
  assert.doesNotMatch(api, /debitCredits|creditsFor|INSUFFICIENT_CREDITS/);
  assert.doesNotMatch(twaView, /chargeAction|credits/i);
});
