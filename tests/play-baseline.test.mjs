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
