#!/usr/bin/env python3
"""Blocking package-level checks for generated native Kotlin/Compose builds."""
import json, re, struct, sys, zipfile
from pathlib import Path

apk = Path(sys.argv[1])
aab = Path(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2] else None
report = {"apk": str(apk), "aab": str(aab) if aab else None, "errors": [], "warnings": [], "checks": {}}
def fail(code, message):
    report["errors"].append({"code": code, "message": message})
    print(f"::error::[{code}] {message}")
def check_elf(name, data):
    if len(data) < 52 or data[:4] != b'\x7fELF':
        fail('INVALID_ELF', f'{name} is not a valid ELF shared library.')
        return None
    cls = data[4]
    if cls == 2:
        phoff = struct.unpack_from('<Q', data, 0x20)[0]; entsize, count = struct.unpack_from('<HH', data, 0x36); off, fmt = 48, '<Q'
    elif cls == 1:
        phoff = struct.unpack_from('<I', data, 0x1c)[0]; entsize, count = struct.unpack_from('<HH', data, 0x2a); off, fmt = 28, '<I'
    else:
        fail('ELF_CLASS', f'{name} has unsupported ELF class {cls}.'); return None
    aligns = []
    for i in range(count):
        p = phoff + i * entsize
        if p + entsize > len(data):
            fail('ELF_HEADER', f'{name} has malformed program headers.'); return None
        if struct.unpack_from('<I', data, p)[0] == 1: aligns.append(struct.unpack_from(fmt, data, p + off)[0])
    if not aligns:
        fail('ELF_LOAD_SEGMENTS', f'{name} has no PT_LOAD segments.'); return None
    return min(aligns)

if not apk.is_file() or apk.stat().st_size < 10000:
    fail('APK_MISSING', 'Release APK is missing or implausibly small.')
else:
    try:
        with zipfile.ZipFile(apk) as z:
            names = z.namelist()
            if not any(n.startswith('classes') and n.endswith('.dex') for n in names): fail('DEX_MISSING', 'APK contains no DEX bytecode.')
            if 'AndroidManifest.xml' not in names: fail('MANIFEST_MISSING', 'APK has no AndroidManifest.xml.')
            for n in names:
                low = n.lower()
                if low.endswith(('.jks','.keystore','.p12','.pfx')) or 'service-account' in low or 'service_account' in low:
                    fail('PACKAGED_SECRET', f'Potential signing or service credential is packaged: {n}.')
                if n.endswith('.so'):
                    alignment = check_elf(n, z.read(n))
                    abi = n.split('/')[1] if n.startswith('lib/') and len(n.split('/')) > 2 else ''
                    if abi in ('arm64-v8a','x86_64') and alignment is not None and alignment < 16384:
                        fail('PAGE_SIZE_16K', f'{n} has {alignment}-byte PT_LOAD alignment; rebuild with 16 KB page-size support.')
            libs = [n for n in names if n.startswith('lib/') and n.endswith('.so')]
            abis = sorted({n.split('/')[1] for n in libs if len(n.split('/')) > 2})
            if libs and 'arm64-v8a' not in abis: fail('NO_ARM64', 'APK includes native libraries but has no arm64-v8a ABI.')
            report['checks']['abis'] = abis
            report['checks']['apkBytes'] = apk.stat().st_size
    except zipfile.BadZipFile:
        fail('APK_CORRUPT', 'APK is not a valid ZIP archive.')
if aab:
    if not aab.is_file() or aab.stat().st_size < 10000:
        fail('AAB_MISSING', 'Release App Bundle is missing or implausibly small.')
    else:
        try:
            with zipfile.ZipFile(aab) as z:
                names = z.namelist()
                if 'BundleConfig.pb' not in names or 'base/manifest/AndroidManifest.xml' not in names:
                    fail('AAB_LAYOUT', 'App Bundle is missing BundleConfig.pb or base manifest.')
                report['checks']['aabBytes'] = aab.stat().st_size
        except zipfile.BadZipFile:
            fail('AAB_CORRUPT', 'AAB is not a valid ZIP archive.')
Path('.wybuild-out').mkdir(exist_ok=True)
Path('.wybuild-out/native-quality-report.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report, indent=2))
sys.exit(1 if report['errors'] else 0)
