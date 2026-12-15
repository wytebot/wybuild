import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const config = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

test('Vercel config declares the official schema for editor and deployment validation', () => {
  assert.equal(config.$schema, 'https://openapi.vercel.sh/vercel.json');
});

test('Vercel function includeFiles values use schema-compatible string globs', () => {
  assert.ok(config.functions && typeof config.functions === 'object');
  for (const [entrypoint, settings] of Object.entries(config.functions)) {
    assert.ok(typeof settings === 'object' && settings !== null, `${entrypoint} settings must be an object`);
    if (Object.hasOwn(settings, 'includeFiles')) {
      assert.equal(typeof settings.includeFiles, 'string', `${entrypoint}.includeFiles must be a string`);
      assert.ok(settings.includeFiles.trim().length > 0, `${entrypoint}.includeFiles must not be empty`);
    }
    assert.ok(fs.existsSync(new URL('../' + entrypoint, import.meta.url)), `${entrypoint} must exist`);
  }
});

test('Vercel API bundle includes both workflow helpers and API libraries', () => {
  const include = config.functions['api/index.js'].includeFiles;
  assert.equal(include, '{workflow/**,lib/**}');
  for (const path of [
    'workflow/wybuild/android-smoke.sh',
    'workflow/wybuild/android-quality-gates.py',
    'workflow/wybuild/capacitor-finalize.py',
    'workflow/wybuild/native-quality-gates.py',
    'workflow/wybuild/native-emulator-smoke.sh',
    'lib/kv.js',
  ]) assert.ok(fs.existsSync(new URL('../' + path, import.meta.url)), `${path} must exist`);
});
