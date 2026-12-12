"""Behavioral tests: API 36 alignment, Kotlin DSL, scoped storage, assetlinks, bundle checks, mirror parity."""
import json, os, shutil, subprocess, sys, tempfile, unittest, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FINALIZER = ROOT / 'workflow/wybuild/capacitor-finalize.py'
GATES = ROOT / 'workflow/wybuild/android-quality-gates.py'

GROOVY = '''apply plugin: 'com.android.application'
android {
    namespace "com.example.app"
    compileSdk rootProject.ext.compileSdkVersion
    defaultConfig {
        applicationId "com.example.app"
        targetSdkVersion rootProject.ext.targetSdkVersion
        versionCode 1
        versionName "1.0"
    }
    buildTypes {
        release {
            minifyEnabled false
            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'
        }
    }
}
'''
KOTLIN = '''plugins { id("com.android.application") }
android {
    namespace = "com.example.app"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.example.app"
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
    }
    buildTypes {
        getByName("release") {
            isMinifyEnabled = false
        }
    }
}
'''
MANIFEST = '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application><activity android:name="com.example.app.MainActivity" /></application></manifest>'

def project(root, kts=False, agp='8.7.2', gradle='8.11.1'):
    android = root / 'android'
    java = android / 'app/src/main/java/com/example/app'
    java.mkdir(parents=True)
    (android / 'gradle/wrapper').mkdir(parents=True)
    (android / 'app/src/main/AndroidManifest.xml').write_text(MANIFEST)
    (java / 'MainActivity.java').write_text('package com.example.app;\n\nimport com.getcapacitor.BridgeActivity;\n\npublic class MainActivity extends BridgeActivity {}\n')
    if kts:
        (android / 'app/build.gradle.kts').write_text(KOTLIN)
        (android / 'build.gradle.kts').write_text(f'plugins {{\n    id("com.android.application") version "{agp}" apply false\n}}\n')
    else:
        (android / 'app/build.gradle').write_text(GROOVY)
        (android / 'build.gradle').write_text(f"buildscript {{ dependencies {{ classpath 'com.android.tools.build:gradle:{agp}' }} }}\n")
        (android / 'variables.gradle').write_text('ext {\n    compileSdkVersion = 35\n    targetSdkVersion = 35\n}\n')
    (android / 'gradle/wrapper/gradle-wrapper.properties').write_text(f'distributionUrl=https\\://services.gradle.org/distributions/gradle-{gradle}-all.zip\n')
    return android

def finalize(root, config=None, *flags, **extra):
    env = {**os.environ, 'GITHUB_WORKSPACE': str(root), 'TWA_CONFIG': json.dumps({'packageId': 'com.example.app', **(config or {})}), **extra}
    return subprocess.run([sys.executable, str(FINALIZER), *flags, str(root / 'android')], env=env, text=True, capture_output=True)

class PlayBaselineTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.root = Path(self.tmp.name)
    def tearDown(self):
        self.tmp.cleanup()

    def test_groovy_project_is_aligned_to_api_36_idempotently(self):
        android = project(self.root, gradle='8.9')
        for _ in range(2):
            run = finalize(self.root); self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        variables = (android / 'variables.gradle').read_text()
        self.assertIn('compileSdkVersion = 36', variables); self.assertIn('targetSdkVersion = 36', variables)
        self.assertIn('gradle:8.9.1', (android / 'build.gradle').read_text())
        self.assertIn('gradle-8.11.1-all', (android / 'gradle/wrapper/gradle-wrapper.properties').read_text())
        app = (android / 'app/build.gradle').read_text()
        self.assertEqual(app.count('minifyEnabled true'), 1); self.assertEqual(app.count('proguardFiles'), 1)

    def test_kotlin_dsl_project_gets_kotlin_syntax(self):
        android = project(self.root, kts=True)
        for _ in range(2):
            run = finalize(self.root, {'abiFilters': ['arm64-v8a']}); self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        app = (android / 'app/build.gradle.kts').read_text()
        for expected in ('compileSdk = 36', 'targetSdk = 36', 'isMinifyEnabled = true', 'isShrinkResources = true',
                         'abiFilters += listOf("arm64-v8a")', 'debugSymbolLevel = "FULL"', 'versionCode = 1', 'versionName = "1.0.0"',
                         'maybeCreate("release")'):
            self.assertIn(expected, app)
        self.assertTrue(app.startswith('import java.util.Properties\n'))
        self.assertEqual(app.count('maybeCreate("release")'), 1)
        self.assertNotIn("abiFilters '", app)
        self.assertIn('version "8.9.1"', (android / 'build.gradle.kts').read_text())

    def test_unsafe_toolchain_fails_without_partial_edits(self):
        android = project(self.root, agp='7.4.2')
        run = finalize(self.root, None, '--align-sdk')
        self.assertNotEqual(run.returncode, 0); self.assertIn('AGP_UNSUPPORTED', run.stderr)
        self.assertIn('compileSdkVersion = 35', (android / 'variables.gradle').read_text())

    def test_downloads_plugin_has_no_mkdirs_gate_and_media_picker_is_registered(self):
        android = project(self.root)
        self.assertEqual(finalize(self.root).returncode, 0)
        java = android / 'app/src/main/java/com/example/app'
        downloads = (java / 'wybuild/WyBuildDownloadsPlugin.java').read_text()
        self.assertNotIn('mkdirs', downloads); self.assertNotIn('getExternalStoragePublicDirectory', downloads)
        self.assertIn('setDestinationInExternalPublicDir', downloads); self.assertIn('setDestinationInExternalFilesDir', downloads)
        self.assertIn('ACTION_PICK_IMAGES', (java / 'wybuild/WyBuildMediaPlugin.java').read_text())
        self.assertIn('registerPlugin(WyBuildMediaPlugin.class)', (java / 'MainActivity.java').read_text())
        self.assertNotIn('READ_MEDIA', (android / 'app/src/main/AndroidManifest.xml').read_text())

    @unittest.skipUnless(shutil.which('keytool'), 'keytool not installed')
    def test_assetlinks_uses_release_and_play_certificates_only(self):
        project(self.root)
        ks = self.root / 'k.jks'
        subprocess.run(['keytool', '-genkeypair', '-alias', 'a', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '30', '-keystore', str(ks),
                        '-storepass', 'secret12', '-keypass', 'secret12', '-dname', 'CN=t'], check=True, capture_output=True)
        env = {'WB_KEYSTORE_PATH': str(ks), 'WB_KEY_ALIAS': 'a', 'BUBBLEWRAP_KEYSTORE_PASSWORD': 'secret12', 'BUBBLEWRAP_KEY_PASSWORD': 'secret12'}
        config = {'nativeFeatures': ['deeplinks'], 'webUrl': 'https://example.com', 'playSigningFingerprint': 'AB' * 32}
        links = self.root / '.wybuild-out/dist/assetlinks.json'
        for extra in ({'USE_KEYSTORE': 'false', 'SIGN_MODE': ''}, {'USE_KEYSTORE': 'true', 'SIGN_MODE': 'remote'}):
            run = finalize(self.root, config, **env, **extra); self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
            self.assertFalse(links.exists())
        run = finalize(self.root, config, **env, USE_KEYSTORE='true', SIGN_MODE=''); self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        prints = json.loads(links.read_text())[0]['target']['sha256_cert_fingerprints']
        self.assertEqual(len(prints), 2); self.assertEqual(prints[1], ':'.join(['AB'] * 32))

    def bundle(self, target, status='passed'):
        out = self.root / '.wybuild-out'; out.mkdir(exist_ok=True)
        (out / 'bundletool-validate.status').write_text(status)
        (out / 'aab-manifest.xml').write_text(f'<manifest><uses-sdk android:targetSdkVersion="{target}"/><application><activity android:screenOrientation="1"/></application></manifest>')
        (out / 'aab-size.csv').write_text('MIN,MAX\n1000,2000\n')
        aab = self.root / 'app.aab'
        with zipfile.ZipFile(aab, 'w') as z: z.writestr('base/manifest/AndroidManifest.xml', b'x')
        env = {**os.environ, 'GITHUB_WORKSPACE': str(self.root), 'TWA_CONFIG': '{}'}
        run = subprocess.run([sys.executable, str(GATES), '--aab', str(aab)], env=env, text=True, capture_output=True)
        return run, json.loads((out / 'android-quality-report.json').read_text())

    def test_bundle_report_passes_and_warns_about_orientation_lock(self):
        run, report = self.bundle(36)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(report['bundle']['downloadBytes'], {'min': 1000, 'max': 2000})
        self.assertIn('LARGE_SCREEN_RESTRICTION', [w['code'] for w in report['warnings']])

    def test_bundle_report_blocks_old_target_and_invalid_bundle(self):
        run, report = self.bundle(35, status='failed')
        self.assertEqual(run.returncode, 2)
        self.assertEqual({'BUNDLE_INVALID', 'PLAY_TARGET_API_TOO_LOW'}, {e['code'] for e in report['errors']})

    def test_mirrored_files_are_identical(self):
        for source in (ROOT / 'workflow/wybuild').iterdir():
            if source.is_file():
                self.assertEqual(source.read_bytes(), (ROOT / '.github/wybuild' / source.name).read_bytes(), source.name)

if __name__ == '__main__':
    unittest.main()
