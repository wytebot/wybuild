import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('playbilling is an accepted, priced, Capacitor-only native feature on the server', () => {
  const api = read('api/index.js');
  assert.ok(api.match(/const NATIVE_OPTIN = \[([^\]]+)\]/)[1].includes("'playbilling'"));
  assert.ok(api.match(/const CAPACITOR_ONLY_FEATURES = new Set\(\[([^\]]+)\]/)[1].includes("'playbilling'"));
  assert.match(api, /CONFIG_FEATURE_PRICES = \{[^}]*playbilling: 3/);
});

test('playbilling is offered in the UI and blocked for the TWA shell', () => {
  const ui = read('src/components/twa/TwaView.tsx');
  assert.match(ui, /id: 'playbilling', label: 'Google Play Billing'/);
  assert.match(ui, /CAPACITOR_ONLY_NATIVE_FEATURES = new Set\([^)]*'playbilling'/);
});

test('both workflow copies install the plugin only when ticked and stub it otherwise', () => {
  for (const f of ['workflow/wybuild-twa.yml', '.github/workflows/wybuild-twa.yml']) {
    const y = read(f);
    assert.match(y, /wbFeatures\.includes\('playbilling'\)\) p\.dependencies\['@capgo\/native-purchases'\]/, f);
    assert.match(y, /--alias:@capgo\/native-purchases=\.\/wybuild-purchases-stub\.js/, f);
    assert.match(y, /'deeplinks','localnotifications','playbilling'\];\n\s+const incompatible/, f);
    assert.ok(!/p\.dependencies = \{[^}]*native-purchases/.test(y), `${f}: plugin must not be unconditional`);
  }
});

test('bridge exposes playBilling and the BILLING permission is declared only for the feature', () => {
  for (const d of ['workflow/wybuild', '.github/wybuild']) {
    const b = read(`${d}/capacitor-bridge.entry.js`);
    assert.match(b, /from '@capgo\/native-purchases'/);
    for (const m of ['isSupported', 'products', 'purchase', 'restore', 'owned']) assert.match(b, new RegExp(`playBilling: \\{[\\s\\S]*${m}:`), m);
    assert.match(read(`${d}/capacitor-finalize.py`), /if 'playbilling' in _selected_features: names\.append\('com\.android\.vending\.BILLING'\)/);
  }
});
