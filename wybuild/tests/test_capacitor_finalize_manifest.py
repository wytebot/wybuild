"""Regression test for manifest matching used by capacitor-finalize.py."""
import re
import unittest
import os
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

class FinalizerManifestTests(unittest.TestCase):
    def test_share_target_regex_matches_main_activity(self):
        source = (ROOT / 'workflow/wybuild/capacitor-finalize.py').read_text(encoding='utf-8')
        # Ensure the production share-target matcher uses a real regex word boundary,
        # not the old raw-string `\\b` that matched a literal backslash.
        self.assertIn("re.search(r'<activity\\b(?=[^>]*android:name=\"[^\"]*MainActivity\")[^>]*>', manifest_text)", source)
        manifest = '''<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application><activity android:name="com.example.MainActivity" android:exported="true"></activity></application></manifest>'''
        match = re.search(r'<activity\b(?=[^>]*android:name="[^"]*MainActivity")[^>]*>', manifest)
        self.assertIsNotNone(match)
        self.assertIn('com.example.MainActivity', match.group(0))

    def test_workflow_copies_are_synced_except_app_url_placeholder(self):
        template = (ROOT / 'workflow/wybuild-twa.yml').read_text(encoding='utf-8')
        installed = (ROOT / '.github/workflows/wybuild-twa.yml').read_text(encoding='utf-8')
        self.assertEqual(template.replace('__WYBUILD_APP_URL__', 'https://wybuild-black.vercel.app'), installed)

    def test_custom_scheme_return_filter_is_generated_and_blocked_schemes_are_checked(self):
        source = (ROOT / 'workflow/wybuild/capacitor-finalize.py').read_text(encoding='utf-8')
        self.assertIn('Custom-scheme return path enabled', source)
        self.assertIn('blocked = {', source)
        self.assertIn('android:scheme=\"{scheme}\"', source)

    def test_kotlin_main_activity_receives_generated_plugin_registration_idempotently(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            android = root / 'android'
            java = android / 'app/src/main/java/com/example/app'
            java.mkdir(parents=True)
            (android / 'app/src/main/AndroidManifest.xml').write_text(
                '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application><activity android:name="com.example.app.MainActivity" /></application></manifest>',
                encoding='utf-8',
            )
            (android / 'app/build.gradle').write_text(
                'plugins { id "com.android.application" }\nandroid { namespace "com.example.app" }\n',
                encoding='utf-8',
            )
            activity = java / 'MainActivity.kt'
            activity.write_text(
                'package com.example.app\n\nimport com.getcapacitor.BridgeActivity\n\nclass MainActivity : BridgeActivity()\n',
                encoding='utf-8',
            )
            env = os.environ.copy()
            env.update({'GITHUB_WORKSPACE': str(root), 'TWA_CONFIG': '{"packageId":"com.example.app"}'})
            finalizer = ROOT / 'workflow/wybuild/capacitor-finalize.py'
            for _ in range(2):
                result = subprocess.run(['python3', str(finalizer), str(android)], env=env, text=True, capture_output=True)
                self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            patched = activity.read_text(encoding='utf-8')
            self.assertIn('import com.example.app.wybuild.WyBuildDownloadsPlugin', patched)
            self.assertIn('class MainActivity : BridgeActivity() {', patched)
            self.assertIn('super.onCreate(savedInstanceState)', patched)
            self.assertIn('registerPlugin(WyBuildDownloadsPlugin::class.java)', patched)
            self.assertEqual(patched.count('registerPlugin(WyBuildDownloadsPlugin::class.java)'), 1)
            self.assertEqual(patched.count('registerPlugin(WyBuildPermissionsPlugin::class.java)'), 1)
            self.assertTrue((java / 'wybuild/WyBuildPermissionsPlugin.java').is_file())
            self.assertTrue((java / 'wybuild/WyBuildDownloadsPlugin.java').is_file())
            self.assertTrue((java / 'wybuild/WyBuildPermissionsPlugin.java').is_file())

    def test_java_main_activity_still_gets_generated_plugin_registration(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            android = root / 'android'
            java = android / 'app/src/main/java/com/example/javaapp'
            java.mkdir(parents=True)
            (android / 'app/src/main/AndroidManifest.xml').write_text(
                '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application><activity android:name="com.example.javaapp.MainActivity" /></application></manifest>',
                encoding='utf-8',
            )
            (android / 'app/build.gradle').write_text('android { namespace "com.example.javaapp" }\n', encoding='utf-8')
            activity = java / 'MainActivity.java'
            activity.write_text(
                'package com.example.javaapp;\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {\n}\n',
                encoding='utf-8',
            )
            env = os.environ.copy()
            env.update({'GITHUB_WORKSPACE': str(root), 'TWA_CONFIG': '{"packageId":"com.example.javaapp"}'})
            result = subprocess.run(['python3', str(ROOT / 'workflow/wybuild/capacitor-finalize.py'), str(android)], env=env, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            patched = activity.read_text(encoding='utf-8')
            self.assertIn('registerPlugin(WyBuildDownloadsPlugin.class);', patched)

    def test_r8_abi_and_manifest_hardening_are_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); android = root / 'android'
            java = android / 'app/src/main/java/com/example/hardened'; java.mkdir(parents=True)
            (android / 'app/src/main/AndroidManifest.xml').write_text(
                '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application><activity android:name="com.example.hardened.MainActivity"><intent-filter><action android:name="android.intent.action.MAIN" /></intent-filter></activity><service android:name="com.example.Service" /></application></manifest>', encoding='utf-8')
            gradle_text = 'plugins { id "com.android.application" }\nandroid {\n namespace "com.example.hardened"\n defaultConfig { applicationId "com.example.hardened" }\n buildTypes { release { minifyEnabled false } }\n}\n'
            (android / 'app/build.gradle').write_text(gradle_text, encoding='utf-8')
            (java / 'MainActivity.java').write_text('package com.example.hardened;\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {}\n', encoding='utf-8')
            env = os.environ.copy(); env.update({'GITHUB_WORKSPACE': str(root), 'TWA_CONFIG': '{"packageId":"com.example.hardened","abiFilters":["arm64-v8a"],"minifyEnabled":true,"shrinkResources":true}'})
            finalizer = ROOT / 'workflow/wybuild/capacitor-finalize.py'
            for _ in range(2):
                result = subprocess.run(['python3', str(finalizer), str(android)], env=env, text=True, capture_output=True)
                self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            gradle = (android / 'app/build.gradle').read_text()
            self.assertIn("abiFilters 'arm64-v8a'", gradle)
            self.assertIn('minifyEnabled true', gradle)
            self.assertIn('shrinkResources true', gradle)
            self.assertEqual(gradle.count("ndk { debugSymbolLevel 'FULL' }"), 1)
            rules = (android / 'app/proguard-rules.pro').read_text()
            self.assertEqual(rules.count('WyBuild generated rules'), 1)
            manifest = (android / 'app/src/main/AndroidManifest.xml').read_text()
            self.assertIn('android:usesCleartextTraffic="false"', manifest)
            self.assertIn('android:allowBackup="false"', manifest)
            self.assertIn('android:exported="true"', manifest)
            self.assertIn('android:exported="false"', manifest)
            self.assertTrue((android / 'app/src/main/res/xml/wybuild_network_security_config.xml').exists())
            self.assertTrue((android / 'app/src/main/res/xml/wybuild_data_extraction_rules.xml').exists())

    def test_cleartext_is_rejected_unless_loopback_exception_is_explicit(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); android = root / 'android'; java = android / 'app/src/main/java/com/example/secure'; java.mkdir(parents=True)
            manifest = android / 'app/src/main/AndroidManifest.xml'
            manifest.write_text('<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application android:usesCleartextTraffic="true"><activity android:name="com.example.secure.MainActivity" /></application></manifest>', encoding='utf-8')
            (android / 'app/build.gradle').write_text('android { namespace "com.example.secure" defaultConfig { applicationId "com.example.secure" } }', encoding='utf-8')
            (java / 'MainActivity.java').write_text('package com.example.secure;\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {}\n', encoding='utf-8')
            finalizer = ROOT / 'workflow/wybuild/capacitor-finalize.py'
            env = os.environ.copy(); env.update({'GITHUB_WORKSPACE': str(root), 'TWA_CONFIG': '{"packageId":"com.example.secure"}'})
            blocked = subprocess.run(['python3', str(finalizer), str(android)], env=env, text=True, capture_output=True)
            self.assertNotEqual(blocked.returncode, 0)
            self.assertIn('usesCleartextTraffic=true', blocked.stderr + blocked.stdout)
            env['TWA_CONFIG'] = '{"packageId":"com.example.secure","allowLoopbackCleartext":true}'
            allowed = subprocess.run(['python3', str(finalizer), str(android)], env=env, text=True, capture_output=True)
            self.assertEqual(allowed.returncode, 0, allowed.stderr + allowed.stdout)
            nsc = (android / 'app/src/main/res/xml/wybuild_network_security_config.xml').read_text()
            self.assertIn('<domain includeSubdomains="false">localhost</domain>', nsc)
            self.assertIn('cleartextTrafficPermitted="false"', nsc)
            self.assertIn('android:usesCleartextTraffic="false"', manifest.read_text())

    def test_native_sources_without_gradle_external_native_build_fail_actionably(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            android = root / 'android'
            cpp = android / 'app/src/main/cpp'
            cpp.mkdir(parents=True)
            (cpp / 'CMakeLists.txt').write_text('cmake_minimum_required(VERSION 3.22.1)\nproject(sample)\nadd_library(sample SHARED sample.cpp)\n', encoding='utf-8')
            (cpp / 'sample.cpp').write_text('int sample() { return 1; }\n', encoding='utf-8')
            (android / 'app/src/main/AndroidManifest.xml').write_text(
                '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application><activity android:name="com.example.nativeapp.MainActivity" /></application></manifest>',
                encoding='utf-8',
            )
            (android / 'app/build.gradle').write_text('android { namespace "com.example.nativeapp" }\n', encoding='utf-8')
            java = android / 'app/src/main/java/com/example/nativeapp'
            java.mkdir(parents=True)
            (java / 'MainActivity.java').write_text(
                'package com.example.nativeapp;\nimport com.getcapacitor.BridgeActivity;\npublic class MainActivity extends BridgeActivity {}\n',
                encoding='utf-8',
            )
            env = os.environ.copy()
            env.update({'GITHUB_WORKSPACE': str(root), 'TWA_CONFIG': '{"packageId":"com.example.nativeapp"}'})
            result = subprocess.run(['python3', str(ROOT / 'workflow/wybuild/capacitor-finalize.py'), str(android)], env=env, text=True, capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('has no externalNativeBuild', result.stderr + result.stdout)

    def test_bridge_and_finalizer_template_copies_match(self):
        self.assertEqual((ROOT / 'workflow/wybuild/capacitor-bridge.entry.js').read_bytes(), (ROOT / '.github/wybuild/capacitor-bridge.entry.js').read_bytes())
        self.assertEqual((ROOT / 'workflow/wybuild/capacitor-finalize.py').read_bytes(), (ROOT / '.github/wybuild/capacitor-finalize.py').read_bytes())
        self.assertEqual((ROOT / 'workflow/wybuild/compat-analyzer.mjs').read_bytes(), (ROOT / '.github/wybuild/compat-analyzer.mjs').read_bytes())
        self.assertEqual((ROOT / 'workflow/wybuild/wybuild-smoke.mjs').read_bytes(), (ROOT / '.github/wybuild/wybuild-smoke.mjs').read_bytes())
        self.assertEqual((ROOT / 'workflow/wybuild/android-startup-diagnostics.js').read_bytes(), (ROOT / '.github/wybuild/android-startup-diagnostics.js').read_bytes())
        self.assertEqual((ROOT / 'workflow/wybuild/android-quality-gates.py').read_bytes(), (ROOT / '.github/wybuild/android-quality-gates.py').read_bytes())

if __name__ == '__main__':
    unittest.main()
