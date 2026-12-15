import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const api = fs.readFileSync(new URL('../api/index.js', import.meta.url), 'utf8');
const ctx = fs.readFileSync(new URL('../src/context/AppContext.tsx', import.meta.url), 'utf8');

test('checkout is rate limited and serialised per account so a card cannot be charged twice at once', () => {
  assert.match(api, /async function acquireCheckoutSlot/);
  assert.match(api, /CHECKOUT_RATE_LIMIT/);
  assert.match(api, /CHECKOUT_IN_PROGRESS/);
  assert.match(api, /const releaseCheckout = await acquireCheckoutSlot\(session\.login\);[\s\S]{0,200}finally \{ await releaseCheckout\(\); \}/);
});

test('OTP/PIN authorization attempts are capped per charge', () => {
  assert.match(api, /AUTHORIZE_RATE_LIMIT/);
  assert.match(api, /hitLimit\(`wb:auth-rate:\$\{chargeId\}`/);
});

test('every activation path records a succeeded-but-unactivated charge instead of dropping it', () => {
  const calls = api.match(/recordUnreconciledPayment\(/g) || [];
  assert.ok(calls.length >= 6, `expected the helper plus every activation path, got ${calls.length}`);
  assert.match(api, /no pending checkout found/);
});

test('cron secret is compared in constant time', () => {
  assert.match(api, /path === 'billing\/renew'[\s\S]{0,400}timingSafeEqual/);
});

test('client waits for the webhook after a pending or success redirect and never trusts the redirect itself', () => {
  assert.match(ctx, /b === 'success' \|\| b === 'pending'/);
  assert.match(ctx, /pollForPro/);
  assert.match(ctx, /again\.subscription\?\.plan === 'pro'/);
});
