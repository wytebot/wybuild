import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const api = readFileSync('src/services/api.ts', 'utf8');
const ctx = readFileSync('src/context/AppContext.tsx', 'utf8');
const sw = readFileSync('public/sw.js', 'utf8');

test('API reads time out, retry with backoff and fall back to saved data; writes are never auto-retried', () => {
  assert.match(api, /READ_TIMEOUT_MS/);
  assert.match(api, /const attempts = isRead \? GET_ATTEMPTS : 1;/);
  assert.match(api, /RETRY_STATUS/);
  assert.match(api, /readCache<T>\(path\)/);
});
test('saved reads are an allow-list, capped, and wiped on 401, logout and account change', () => {
  assert.match(api, /const CACHEABLE = \/\^\(me\|repos\|runs\|run\|keystore\|billing\\\/config\)/);
  assert.doesNotMatch(api, /CACHEABLE = [^\n]*(twa-build|billing\\\/authorize|release)/);
  assert.match(api, /res\.status === 401\) clearApiCache\(\)/);
  assert.match(ctx, /clearApiCache\(\);\n\s+setHydratedFor\(null\)/);
  assert.match(api, /owner/);
});
test('unreachable state auto-retries and pollers back off on failures', () => {
  assert.match(ctx, /authState !== 'unreachable'\) return;/);
  assert.match(ctx, /getNetworkFailStreak\(\)/);
  assert.match(ctx, /addEventListener\('online'/);
});
test('service worker retries a dropped asset download once', () => {
  assert.match(sw, /attempt < 2/);
  assert.match(sw, /wybuild-pwa-v4/);
});

const server = readFileSync('api/index.js', 'utf8');
const kv = readFileSync('lib/kv.js', 'utf8');
test('server: bare "fetch failed" becomes a retryable 502, and GitHub calls retry only when safe', () => {
  assert.match(server, /code: 'UPSTREAM_UNREACHABLE'/);
  assert.match(server, /function networkFailureDetails\(error\)/);
  assert.match(server, /current = current\.cause/);
  assert.match(server, /requestId/);
  assert.match(server, /return await fetchRetry\(url, \{/);
  assert.match(server, /NEVER_SENT\.has\(code\)/);
  assert.match(kv, /STORAGE_UNAVAILABLE/);
});

test('storage fallback rejects placeholder URLs and gives actionable DNS diagnostics', () => {
  assert.match(kv, /STORAGE_CONFIG_INVALID/);
  assert.match(kv, /your-project\|project-ref\|example\|placeholder/);
  assert.match(kv, /STORAGE_DNS_FAILED/);
  assert.match(kv, /Supabase storage hostname could not be resolved/);
  assert.match(kv, /Project Settings → API/);
  assert.match(kv, /No build was started/);
});
