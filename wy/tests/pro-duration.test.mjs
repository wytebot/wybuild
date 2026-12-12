import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../api/index.js', import.meta.url), 'utf8');
const grab = (name) => {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} missing`);
  let i = src.indexOf('{', start), depth = 0;
  for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break; }
  return src.slice(start, i + 1);
};
const timeMsSrc = src.match(/const timeMs = .*\n/)[0];
const { addBillingCycle, subscriptionEndMs } = new Function(
  `${timeMsSrc}\n${grab('addBillingCycle')}\n${grab('subscriptionEndMs')}\nreturn { addBillingCycle, subscriptionEndMs };`)();

const d = (s) => new Date(s);
test('month/year math never overflows into the next month', () => {
  assert.equal(addBillingCycle(d('2027-01-31T10:00:00Z'), 'monthly').toISOString(), '2027-02-28T10:00:00.000Z');
  assert.equal(addBillingCycle(d('2028-01-31T10:00:00Z'), 'monthly').toISOString(), '2028-02-29T10:00:00.000Z');
  assert.equal(addBillingCycle(d('2027-12-15T00:00:00Z'), 'monthly').toISOString(), '2028-01-15T00:00:00.000Z');
  assert.equal(addBillingCycle(d('2028-02-29T00:00:00Z'), 'yearly').toISOString(), '2029-02-28T00:00:00.000Z');
  assert.equal(addBillingCycle(d('2026-12-12T09:00:00Z'), 'daily').toISOString(), '2026-12-13T09:00:00.000Z');
});

test('pro end is the paid-through date; cancelling never adds or removes time', () => {
  const paid = '2027-03-01T00:00:00.000Z';
  const active = { plan: 'pro', status: 'active', nextBillingDate: paid };
  assert.equal(subscriptionEndMs(active), Date.parse(paid));
  assert.equal(subscriptionEndMs({ ...active, status: 'cancelled', graceUntil: paid }), Date.parse(paid));
  // legacy rows with a longer grace keep it, but a cancelled row never ends BEFORE what was paid
  assert.equal(subscriptionEndMs({ ...active, status: 'cancelled', graceUntil: '2026-01-01T00:00:00Z' }), Date.parse(paid));
});

test('unknown / malformed subscriptions never unlock pro', () => {
  assert.equal(subscriptionEndMs(null), 0);
  assert.equal(subscriptionEndMs({ plan: 'free', status: 'active', nextBillingDate: '2099-01-01' }), 0);
  assert.equal(subscriptionEndMs({ plan: 'pro', status: 'trialing', nextBillingDate: '2099-01-01' }), 0);
  assert.equal(subscriptionEndMs({ plan: 'pro', status: 'active', nextBillingDate: 'garbage' }), 0);
  assert.equal(subscriptionEndMs({ plan: 'pro', status: 'past_due', nextBillingDate: '2099-01-01' }), 0);
});

test('activation is locked, price-checked and marks completion only after the subscription is written', () => {
  const body = grab('activateFromCharge') ;
  assert.match(body, /withSubscriptionLock/);
  assert.match(body, /PRICING\[pending\.cycle\]/);
  assert.ok(body.indexOf("kv.set(`wb:sub:") < body.lastIndexOf("kv.set(`wb:txdone:"), 'txdone must be written after the subscription');
  assert.doesNotMatch(body, /setUTCMonth|setUTCFullYear/, 'use addBillingCycle');
});

test('cancel grants no flat grace period and /me does not leak payment ids', () => {
  assert.doesNotMatch(src, /CANCELLATION_GRACE_MS/);
  assert.match(src, /subscription: publicSubscription\(sub\)/);
  const pub = grab('publicSubscription');
  assert.doesNotMatch(pub, /customerId|paymentMethodId|flwChargeId/);
});
