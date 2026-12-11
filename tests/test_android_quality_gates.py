import os, struct, subprocess, tempfile, zipfile
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'workflow/wybuild/android-quality-gates.py'


def elf64(alignment):
    data = bytearray(120)
    data[:4] = b'\x7fELF'
    data[4] = 2  # ELFCLASS64
    data[5] = 1  # little endian
    struct.pack_into('<Q', data, 0x20, 64)  # e_phoff
    struct.pack_into('<HH', data, 0x36, 56, 1)  # e_phentsize, e_phnum
    struct.pack_into('<I', data, 64, 1)  # PT_LOAD
    struct.pack_into('<Q', data, 64 + 48, alignment)
    return bytes(data)


class AndroidQualityGateTests(unittest.TestCase):
    def run_gate(self, root, apk, target='35', override='false'):
        env = os.environ.copy()
        env['GITHUB_WORKSPACE'] = str(root)
        env['TWA_CONFIG'] = '{"abiFilters":["arm64-v8a"],"androidPermissions":[]}'
        return subprocess.run(['python3', str(SCRIPT), str(apk), target, override], cwd=root, env=env, text=True, capture_output=True)

    def make_project(self, root):
        (root / 'src').mkdir()
        (root / 'src/app.ts').write_text('navigator.mediaDevices.getUserMedia({audio:true})')
        (root / '.wybuild-out').mkdir()

    def make_apk(self, path, alignment):
        with zipfile.ZipFile(path, 'w') as z:
            z.writestr('assets/public/index.html', '<html></html>')
            z.writestr('lib/arm64-v8a/libfixture.so', elf64(alignment))

    def test_target_35_fails_for_any_misaligned_library(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td); self.make_project(root); apk = root / 'app.apk'; self.make_apk(apk, 4096)
            result = self.run_gate(root, apk)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('PAGE_SIZE_16K', result.stdout)

    def test_target_35_passes_for_16k_library(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td); self.make_project(root); apk = root / 'app.apk'; self.make_apk(apk, 16384)
            result = self.run_gate(root, apk)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertTrue((root / '.wybuild-out/android-quality-report.json').exists())

    def test_explicit_override_warns_instead_of_failing(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td); self.make_project(root); apk = root / 'app.apk'; self.make_apk(apk, 4096)
            result = self.run_gate(root, apk, override='true')
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn('override', result.stdout.lower())

    def test_permission_scanner_proposes_without_auto_granting(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td); self.make_project(root); apk = root / 'app.apk'; self.make_apk(apk, 16384)
            result = self.run_gate(root, apk, target='34')
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            report = (root / '.wybuild-out/android-quality-report.json').read_text()
            self.assertIn('RECORD_AUDIO', report)
            self.assertIn('PERMISSION_SUGGESTION', result.stdout)

    def test_committed_android_project_without_capacitor_settings_fails(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td); self.make_project(root); (root/'android/app').mkdir(parents=True)
            (root/'android/app/build.gradle').write_text("android { namespace 'com.example.app' }")
            apk = root / 'app.apk'; self.make_apk(apk, 16384)
            result = self.run_gate(root, apk, target='34')
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('ANDROID_NOT_CAPACITOR', result.stdout)


if __name__ == '__main__': unittest.main()
