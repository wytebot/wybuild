import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { execFileSync } = require('node:child_process');
const root = path.resolve(new URL('..', import.meta.url).pathname);
const script = path.join(root, 'workflow/wybuild/native-quality-gates.py');

test('native quality gate accepts a minimally well-formed APK and AAB package structure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wybuild-native-quality-'));
  try {
    const apk = path.join(dir, 'app.apk');
    const aab = path.join(dir, 'app.aab');
    execFileSync('python3', ['-c', `import zipfile,sys\nfor p, names in [(sys.argv[1], ['AndroidManifest.xml','classes.dex']), (sys.argv[2], ['BundleConfig.pb','base/manifest/AndroidManifest.xml'])]:\n z=zipfile.ZipFile(p,'w')\n for n in names: z.writestr(n,b'fixture')
 z.writestr('assets/payload.bin', b'x'*12000)\n z.close()`, apk, aab]);
    const result = spawnSync('python3', [script, apk, aab], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const report = JSON.parse(fs.readFileSync(path.join(dir, '.wybuild-out/native-quality-report.json'), 'utf8'));
    assert.deepEqual(report.errors, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('native quality gate blocks APKs containing signing credentials', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wybuild-native-secret-'));
  try {
    const apk = path.join(dir, 'app.apk');
    execFileSync('python3', ['-c', `import zipfile,sys\nz=zipfile.ZipFile(sys.argv[1],'w')\nfor n in ['AndroidManifest.xml','classes.dex','assets/release.jks']: z.writestr(n,b'fixture')
z.writestr('assets/payload.bin', b'x'*12000)\nz.close()`, apk]);
    const result = spawnSync('python3', [script, apk], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /PACKAGED_SECRET/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
