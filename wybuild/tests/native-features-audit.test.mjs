import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
for (const dir of ['workflow/wybuild', '.github/wybuild']) {
  test(`${dir}: bridge keeps notification ids in the Android int range and asks permission first`, () => {
    const b = read(`${dir}/capacitor-bridge.entry.js`);
    assert.doesNotMatch(b, /schedule: \(title, body, id = Date\.now\(\)/);
    assert.match(b, /% 2147483647/);
    assert.match(b, /LocalNotifications\.requestPermissions\(\)/);
  });
  test(`${dir}: URL objects are rewritten to the live API and files fall back to private storage`, () => {
    const b = read(`${dir}/capacitor-bridge.entry.js`);
    assert.match(b, /raw instanceof URL \? raw\.href/);
    assert.match(b, /Directory\.Data/);
  });
  test(`${dir}: finalizer permissions, share target and bluetooth fixes are present`, () => {
    const f = read(`${dir}/capacitor-finalize.py`);
    assert.match(f, /PERMISSION_NOT_DECLARED/);
    assert.match(f, /approximateGranted/);
    assert.match(f, /handleOnNewIntent/);
    assert.match(f, /wybuild-shared/);
    assert.ok(f.includes(String.raw`re.search(r'android\.permission\.BLUETOOTH\b', _mt)`));
    assert.match(f, /request\.setAllowedOverRoaming\(true\)/);
  });
  test(`${dir}: TWA download picks a free file name on Android 9 and older`, () => {
    const a = read(`${dir}/WyBuildActivity.java`);
    assert.match(a, /uniqueDownloadName\(name\)/);
    assert.match(a, /uniqueDownloadName\(safe\)/);
  });
}
test('navigator.share with files opens the share sheet', () => {
  assert.match(read('workflow/wybuild/wybuild-autowire.js'), /writeCache\('wybuild-share\//);
});
