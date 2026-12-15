import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = () => readFile(new URL('../api/index.js', import.meta.url), 'utf8');

test('webhook forwards only PotHub (WyteLab credits) and DFox; WyCut, Kivora and Wyticle are gone', async () => {
  const src = await source();
  assert.doesNotMatch(src, /wycut|kivora|wyticle/i);
  assert.match(src, /POTHUB_PAYMENT_CONFIRM_URL/);
  assert.match(src, /DFOX_PAYMENT_CONFIRM_URL/);
});

test('DFox settlement is forwarded only after the direct Flutterwave charge lookup', async () => {
  const src = await source();
  const fetched = src.indexOf('charge = await getCharge(String(id))');
  const lookup = src.indexOf("/^dfox_[A-Za-z0-9-]{8,100}$/i.test(String(referenceHint || ''))");
  const settle = src.indexOf("/^dfox_[A-Za-z0-9-]{8,100}$/i.test(ref)");
  assert.ok(fetched > 0 && lookup > fetched, 'reference-only DFox lookup sits in webhook reconciliation');
  assert.ok(settle > lookup, 'DFox settlement branch exists after the authoritative charge is loaded');
  assert.match(src, /DFOX_WEBHOOK_SHARED_SECRET/);
  assert.match(src, /DFOX_PAYMENT_CONFIRM_URL must use HTTPS/);
  assert.match(src, /DFox confirmation endpoint returned HTTP/);
});

test('DFox branch forwards only authoritative charge fields, never webhook body fields', async () => {
  const src = await source();
  const a = src.indexOf("/^dfox_[A-Za-z0-9-]{8,100}$/i.test(ref)");
  const block = src.slice(a, src.indexOf('} else {', a + 200));
  assert.match(block, /Number\(charge\.amount\)/);
  assert.match(block, /String\(charge\.currency/);
  assert.doesNotMatch(block, /webhook\??\.data\??\.(amount|status|currency)/);
  assert.match(block, /verifiedStatus === 'succeeded' \|\| terminalFailure/);
});

test('setup docs describe DFox and no longer mention the removed apps', async () => {
  const docs = await readFile(new URL('../FLUTTERWAVE-WEBHOOK-SETUP.md', import.meta.url), 'utf8');
  const env = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
  assert.match(docs, /DFOX_PAYMENT_CONFIRM_URL/);
  assert.match(docs, /WYBUILD_WEBHOOK_SHARED_SECRET/);
  assert.doesNotMatch(docs + env, /wycut|kivora|wyticle/i);
});
