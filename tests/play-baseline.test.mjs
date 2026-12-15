import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('workflow marker matches the API in both copies', () => {
  const version = /TWA_WORKFLOW_VERSION = (\d+);/.exec(read('api/index.js'))[1];
  for (const path of ['workflow/wybuild-twa.yml', '.github/workflows/wybuild-twa.yml'])
    assert.match(read(path), new RegExp(`wybuild-twa-workflow-version: ${version}\\b`));
});

test('new helper is installed with the workflow and sizeBudgetMb is wired end to end', () => {
  assert.match(read('api/index.js'), /\.github\/wybuild\/android-smoke\.sh/);
  assert.match(read('api/index.js'), /out\.sizeBudgetMb/);
  assert.match(read('src/types/index.ts'), /sizeBudgetMb\?: number/);
  assert.match(read('src/components/twa/TwaView.tsx'), /sizeBudgetMb/);
});


test('Vercel packages workflow helpers required by the API at runtime', () => {
  const config = JSON.parse(read('vercel.json'));
  const include = config.functions['api/index.js'].includeFiles;
  assert.equal(typeof include, 'string', 'Vercel includeFiles must be a string glob');
  assert.equal(include, '{workflow/**,lib/**}', 'both runtime directories must be covered by one valid glob string');
  assert.match(include, /workflow\/\*\*/, 'workflow helper directory must be included');
  assert.match(include, /lib\/\*\*/, 'API library directory must be included');
  for (const helper of [
    'workflow/wybuild/android-smoke.sh',
    'workflow/wybuild/android-quality-gates.py',
    'workflow/wybuild/capacitor-finalize.py',
    'workflow/wybuild/native-quality-gates.py',
    'workflow/wybuild/native-emulator-smoke.sh',
  ]) assert.ok(fs.existsSync(new URL('../' + helper, import.meta.url)), `${helper} must exist in deployment source`);
});
