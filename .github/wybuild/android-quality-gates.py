#!/usr/bin/env python3
"""Deterministic Android project and packaged APK inspection for WyBuild."""
import json, os, re, sys, zipfile, struct, hashlib
from pathlib import Path

ROOT = Path(os.environ.get('GITHUB_WORKSPACE', '.')).resolve()
OUT = ROOT / '.wybuild-out'
CFG = json.loads(os.environ.get('TWA_CONFIG', '{}') or '{}')
errors, warnings, patches, permissions, libs = [], [], [], [], []
packaged_permissions = []

def emit(level, message):
    print(f'::{level}::{message}')

def fail(code, message):
    errors.append({'code': code, 'message': message})
    emit('error', f'[{code}] {message}')

def warn(code, message):
    warnings.append({'code': code, 'message': message})
    emit('warning', f'[{code}] {message}')

PLAY_BASE_LIMIT_MB = 200
ABI_ELF_64 = ('arm64-v8a', 'x86_64')

def elf_min_alignment(entry, data):
    """Smallest PT_LOAD alignment of an ELF library, or None after recording why it is invalid."""
    if len(data) < 52 or data[:4] != b'\x7fELF':
        fail('INVALID_ELF', f'{entry} is not a valid ELF shared library. Rebuild or remove the invalid native dependency.')
        return None
    cls = data[4]
    if cls == 2:
        phoff = struct.unpack_from('<Q', data, 0x20)[0]; entsize, count = struct.unpack_from('<HH', data, 0x36); alignoff = 48; fmt = '<Q'
    elif cls == 1:
        phoff = struct.unpack_from('<I', data, 0x1c)[0]; entsize, count = struct.unpack_from('<HH', data, 0x2a); alignoff = 28; fmt = '<I'
    else:
        fail('ELF_CLASS', f'{entry} has unsupported ELF class {cls}.')
        return None
    aligns = []
    for i in range(count):
        off = phoff + i * entsize
        if off + entsize > len(data):
            fail('ELF_HEADER', f'{entry} has malformed program headers.')
            break
        if struct.unpack_from('<I', data, off)[0] == 1: aligns.append(struct.unpack_from(fmt, data, off + alignoff)[0])
    if not aligns:
        fail('ELF_LOAD_SEGMENTS', f'{entry} has no PT_LOAD segments.')
        return None
    return min(aligns)

def dex_classes(data):
    """Class descriptors defined in one DEX file."""
    if len(data) < 112 or data[:4] != b'dex\n': return []
    str_off = struct.unpack_from('<I', data, 0x3c)[0]
    type_off = struct.unpack_from('<I', data, 0x44)[0]
    count, class_off = struct.unpack_from('<II', data, 0x60)
    out = []
    for i in range(count):
        type_idx = struct.unpack_from('<I', data, class_off + i * 32)[0]
        string_idx = struct.unpack_from('<I', data, type_off + type_idx * 4)[0]
        pos = struct.unpack_from('<I', data, str_off + string_idx * 4)[0]
        while data[pos] & 0x80: pos += 1  # ULEB128 length prefix
        pos += 1
        out.append(data[pos:data.index(b'\0', pos)].decode('utf-8', errors='replace'))
    return out

def check_duplicate_classes(archive):
    seen, dupes = {}, []
    for name in sorted(n for n in archive.namelist() if re.fullmatch(r'(?:base/dex/)?classes\d*\.dex', n)):
        try: classes = dex_classes(archive.read(name))
        except (struct.error, IndexError, ValueError):
            warn('DEX_PARSE', f'{name} could not be parsed; duplicate-class check was skipped for it.')
            continue
        for cls in classes:
            if cls in seen: dupes.append(f'{cls} ({seen[cls]} and {name})')
            seen[cls] = name
    if dupes: fail('DUPLICATE_CLASS', 'The same class is defined more than once: ' + ', '.join(dupes[:5]) + '. Align or exclude the conflicting dependencies.')

def size_metrics(path):
    groups = {'dex': 0, 'native': 0, 'assets': 0, 'resources': 0, 'other': 0}
    with zipfile.ZipFile(path) as z:
        for info in z.infolist():
            n = info.filename[5:] if info.filename.startswith('base/') else info.filename
            key = ('dex' if n.endswith('.dex') else 'native' if n.startswith('lib/') else 'assets' if n.startswith('assets/')
                   else 'resources' if n.startswith('res/') or n.startswith('resources') else 'other')
            groups[key] += info.compress_size
    total = path.stat().st_size
    budget = CFG.get('sizeBudgetMb')
    if isinstance(budget, (int, float)) and budget > 0 and total > budget * 1048576:
        warn('SIZE_BUDGET', f'{path.name} is {total / 1048576:.1f} MB, over the configured {budget} MB size budget.')
    return {'fileBytes': total, 'compressedBytesByKind': groups, 'budgetMb': budget or None}

LOCKED_ORIENTATIONS = {0, 1, 5, 6, 7, 8, 9, 11, 12, 14}
ORIENTATION_NAMES = {'landscape', 'portrait', 'nosensor', 'sensorlandscape', 'sensorportrait', 'reverselandscape', 'reverseportrait', 'userlandscape', 'userportrait', 'locked'}

def check_large_screen(manifest_text, target_sdk):
    """Accepts aapt xmltree output or plain manifest XML."""
    if target_sdk < 36: return
    values = re.findall(r'screenOrientation(?:\(0x[0-9a-f]+\))?\s*=\s*"?(?:\(type 0x[0-9a-f]+\))?(0x[0-9a-f]+|\w+)', manifest_text)
    locked = any(v.lower() in ORIENTATION_NAMES or (re.fullmatch(r'0x[0-9a-f]+|\d+', v) and int(v, 0) in LOCKED_ORIENTATIONS) for v in values)
    fixed = re.search(r'resizeableActivity(?:\(0x[0-9a-f]+\))?\s*=\s*"?(?:\(type 0x12\)0x0\b|false)', manifest_text)
    if locked or fixed:
        warn('LARGE_SCREEN_RESTRICTION', 'The manifest locks orientation or disables resizing. When targeting API 36, Android 16 ignores these restrictions on displays at least 600dp wide (tablets, unfolded foldables) for most apps; test adaptive layouts there.')

def check_broad_media(names):
    broad = sorted({n.rsplit('.', 1)[-1] for n in names if n.rsplit('.', 1)[-1] in ('READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO')})
    if broad:
        warn('BROAD_MEDIA_PERMISSION', f"{', '.join(broad)} requested. Google Play only allows broad photo/video access for core use cases with a declaration; for one-off uploads use WyBuildNative.media.pick() (system photo picker) and remove the permission.")

def inspect_bundle(aab, allow16):
    """Merge AAB evidence (from bundletool output files in .wybuild-out) into the quality report."""
    report_path = OUT / 'android-quality-report.json'
    report = json.loads(report_path.read_text()) if report_path.exists() else {'schemaVersion': 1, 'warnings': [], 'errors': []}
    bundle = {'file': aab.name}
    status = OUT / 'bundletool-validate.status'
    bundle['bundletoolValidate'] = status.read_text().strip() if status.exists() else 'not-run'
    if bundle['bundletoolValidate'] != 'passed':
        fail('BUNDLE_INVALID', 'bundletool validate did not pass for the App Bundle.')
    xml_file = OUT / 'aab-manifest.xml'
    xml = xml_file.read_text(errors='replace') if xml_file.exists() else ''
    target = re.search(r'android:targetSdkVersion="(\d+)"', xml)
    target_sdk = int(target.group(1)) if target else 0
    bundle['targetSdk'] = target_sdk or None
    if not target_sdk:
        fail('BUNDLE_MANIFEST_UNREADABLE', 'Could not read targetSdkVersion from the bundle manifest dump.')
    elif target_sdk < 36:
        (fail if CFG.get('storeReady') is not False else warn)('PLAY_TARGET_API_TOO_LOW', f'The App Bundle targets API {target_sdk}; Google Play requires 36+.')
    if 'android:debuggable="true"' in xml: fail('RELEASE_DEBUGGABLE', 'The App Bundle is debuggable.')
    if 'android:usesCleartextTraffic="true"' in xml: fail('CLEAR_TEXT_TRAFFIC', 'The App Bundle enables general cleartext traffic.')
    check_large_screen(xml, target_sdk)
    check_broad_media(re.findall(r'<uses-permission[^>]*android:name="([^"]+)"', xml))
    with zipfile.ZipFile(aab) as z:
        native = sorted(n for n in z.namelist() if re.match(r'[^/]+/lib/[^/]+/[^/]+\.so$', n))
        abis = sorted({n.split('/')[2] for n in native})
        bundle['abis'] = abis
        if native and 'arm64-v8a' not in abis:
            fail('NO_ARM64', 'The App Bundle has native libraries but no arm64-v8a ABI.')
        for entry in native:
            minimum = elf_min_alignment(entry, z.read(entry))
            if minimum is not None and entry.split('/')[2] in ABI_ELF_64 and minimum < 16384:
                (warn if allow16 or target_sdk < 35 else fail)('PAGE_SIZE_16K', f'{entry} has {minimum}-byte PT_LOAD alignment.')
        check_duplicate_classes(z)
        bundle['baseModuleCompressedBytes'] = sum(i.compress_size for i in z.infolist() if i.filename.startswith('base/'))
    bundle['size'] = size_metrics(aab)
    size_csv = OUT / 'aab-size.csv'
    rows = size_csv.read_text().strip().splitlines() if size_csv.exists() else []
    if len(rows) >= 2:
        header = rows[0].split(',')
        values = [r.split(',') for r in rows[1:]]
        lo = min(int(r[header.index('MIN')]) for r in values); hi = max(int(r[header.index('MAX')]) for r in values)
        bundle['downloadBytes'] = {'min': lo, 'max': hi}
        if hi > PLAY_BASE_LIMIT_MB * 1000000:
            fail('PLAY_SIZE_LIMIT', f'Estimated device download is {hi / 1000000:.0f} MB, over the {PLAY_BASE_LIMIT_MB} MB limit. Move large content to Play Asset Delivery or shrink the app.')
    else:
        warn('BUNDLE_SIZE_UNKNOWN', 'bundletool get-size output is missing; download size was not checked.')
    report['bundle'] = bundle
    report.setdefault('warnings', []).extend(warnings)
    report.setdefault('errors', []).extend(errors)
    OUT.mkdir(exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2) + '\n')
    readiness = OUT / 'dist/store-readiness.md'
    if readiness.exists():
        size = bundle.get('downloadBytes')
        with readiness.open('a') as f:
            f.write(f"\n## App Bundle (bundletool)\n\n- validate: {bundle['bundletoolValidate']}\n- Target SDK: {target_sdk or 'unknown'}\n- ABIs: {', '.join(abis) or 'no native code'}\n- Estimated download: {str(size['min']) + '–' + str(size['max']) + ' bytes' if size else 'unknown'}\n- Issues: {', '.join(e['code'] for e in errors) or 'no blocking issues'}\n")
    sys.exit(2 if errors else 0)

if len(sys.argv) > 2 and sys.argv[1] == '--aab':
    inspect_bundle(Path(sys.argv[2]), len(sys.argv) > 3 and sys.argv[3].lower() == 'true')

# Project-level configuration report. A committed Android tree is never regenerated here.
android = ROOT / 'android'
app_gradle = android / 'app/build.gradle'
app_kts = android / 'app/build.gradle.kts'
manifest = android / 'app/src/main/AndroidManifest.xml'
project_info = {'committedAndroid': android.is_dir(), 'namespace': None, 'applicationId': None,
                'ndkVersion': None, 'cmakeVersion': None, 'abiFilters': [], 'productFlavors': [],
                'buildTypes': [], 'gradleFile': None, 'androidVariant': CFG.get('androidVariant') or None, 'gradleWrapper': None, 'agpVersion': None, 'kotlinVersion': None, 'compileOptions': {}, 'manifest': manifest.exists()}
if android.is_dir():
    if not (android / 'capacitor.settings.gradle').exists():
        fail('ANDROID_NOT_CAPACITOR', 'A committed android/ directory was found but capacitor.settings.gradle is missing. Add the Capacitor 7 Android project files; WyBuild will not move or overwrite this native project.')
    gradle = app_gradle if app_gradle.exists() else app_kts if app_kts.exists() else None
    if not gradle:
        fail('ANDROID_APP_GRADLE_MISSING', 'Committed android/ has no app/build.gradle or app/build.gradle.kts. Restore the Android app module Gradle file.')
    else:
        txt = gradle.read_text(encoding='utf-8', errors='replace')
        project_info['gradleFile'] = str(gradle.relative_to(ROOT))
        for key, pat in [('namespace', r'namespace\s*(?:=\s*)?["\']([^"\']+)'), ('applicationId', r'applicationId\s*(?:=\s*)?["\']([^"\']+)'), ('ndkVersion', r'ndkVersion\s*(?:=\s*)?["\']([^"\']+)'), ('cmakeVersion', r'version\s*(?:=\s*)?["\'](3\.[0-9.]+)["\']')]:
            m = re.search(pat, txt)
            if m: project_info[key] = m.group(1)
        project_info['abiFilters'] = sorted(set(re.findall(r'abiFilters?\s*(?:\(?\s*)["\'](arm64-v8a|armeabi-v7a|x86_64|x86)["\']', txt)))
        project_info['productFlavors'] = re.findall(r'productFlavors\s*\{([^}]*)\}', txt, re.S)[:1]
        project_info['buildTypes'] = re.findall(r'buildTypes\s*\{([^}]*)\}', txt, re.S)[:1]
        wrapper = android / 'gradle/wrapper/gradle-wrapper.properties'
        if wrapper.exists():
            project_info['gradleWrapper'] = re.search(r'distributionUrl=.*gradle-([0-9.]+)-(?:all|bin)\.zip', wrapper.read_text(errors='replace')).group(1) if re.search(r'distributionUrl=.*gradle-([0-9.]+)-(?:all|bin)\.zip', wrapper.read_text(errors='replace')) else None
        root_gradle_files = [android/'build.gradle', android/'build.gradle.kts', android/'settings.gradle', android/'settings.gradle.kts']
        root_text = '\n'.join(f.read_text(errors='replace') for f in root_gradle_files if f.exists())
        agp = re.search(r'com\.android\.tools\.build:gradle:([0-9.]+)|com\.android\.application[^\n]*version\s+["\']([0-9.]+)', root_text)
        if agp: project_info['agpVersion'] = next((x for x in agp.groups() if x), None)
        kotlin = re.search(r'org\.jetbrains\.kotlin(?:\.android)?[^\n]*version\s+["\']([0-9.]+)|kotlinVersion\s*=\s*["\']([0-9.]+)', root_text)
        if kotlin: project_info['kotlinVersion'] = next((x for x in kotlin.groups() if x), None)
        for key, pat in [('sourceCompatibility', r'sourceCompatibility\s*(?:=\s*)?(?:JavaVersion\.)?VERSION_([0-9_]+)'), ('targetCompatibility', r'targetCompatibility\s*(?:=\s*)?(?:JavaVersion\.)?VERSION_([0-9_]+)'), ('jvmTarget', r'jvmTarget\s*=\s*["\']([0-9.]+)')]:
            m = re.search(pat, txt)
            if m: project_info['compileOptions'][key] = m.group(1).replace('_','.')
        # Known-good WyBuild runner matrix: JDK 21; AGP 8.7-8.13; Gradle 8.9-8.14.
        # Validate boundaries deterministically; unfamiliar minor combinations are surfaced for review.
        try:
            agp_major, agp_minor = map(int, project_info['agpVersion'].split('.')[:2]) if project_info['agpVersion'] else (0,0)
            gradle_parts = project_info['gradleWrapper'].split('.') if project_info['gradleWrapper'] else []
            gradle_major, gradle_minor = (int(gradle_parts[0]), int(gradle_parts[1])) if len(gradle_parts)>1 else (0,0)
            if project_info['agpVersion'] and not (agp_major == 8 and 7 <= agp_minor <= 13): fail('AGP_UNSUPPORTED', f"Android Gradle Plugin {project_info['agpVersion']} is outside WyBuild's verified AGP 8.7–8.13 range. Pin a supported AGP version in android/build.gradle and update the Gradle wrapper to a compatible 8.x version.")
            if project_info['gradleWrapper'] and not (gradle_major == 8 and 9 <= gradle_minor <= 14): fail('GRADLE_UNSUPPORTED', f"Gradle wrapper {project_info['gradleWrapper']} is outside WyBuild's supported Gradle 8.9–8.14 range. Update gradle/wrapper/gradle-wrapper.properties and keep it compatible with AGP.")
            if not project_info['agpVersion'] or not project_info['gradleWrapper']: warn('GRADLE_MATRIX_UNKNOWN', 'Could not determine both AGP and Gradle wrapper versions from committed Android files. Pin the wrapper and AGP explicitly so the build matrix can be verified.')
            variables = android / 'variables.gradle'
            sdk_text = txt + ('\n' + variables.read_text(errors='replace') if variables.exists() else '')
            compile_sdks = [int(x) for x in re.findall(r'compileSdk(?:Version)?\s*(?:=|\()?\s*(\d+)', sdk_text)]
            if compile_sdks and max(compile_sdks) >= 36:
                if project_info['agpVersion'] and agp_major == 8 and agp_minor < 9: fail('AGP_UNSUPPORTED', f"Android Gradle Plugin {project_info['agpVersion']} cannot build compileSdk 36. Use AGP 8.9.1 or newer.")
                if len(gradle_parts) > 1 and tuple(int(x) for x in (gradle_parts + ['0'])[:3]) < (8, 11, 1): fail('GRADLE_UNSUPPORTED', f"Gradle wrapper {project_info['gradleWrapper']} is too old for API 36 builds. Use 8.11.1 or newer.")
            if project_info['kotlinVersion']:
                kv = tuple(int(x) for x in project_info['kotlinVersion'].split('.')[:2])
                if kv < (1,9) or kv > (2,2): fail('KOTLIN_UNSUPPORTED', f"Kotlin Gradle plugin {project_info['kotlinVersion']} is outside the supported 1.9–2.2 range. Pin a compatible Kotlin plugin version.")
        except (ValueError, AttributeError): warn('GRADLE_MATRIX_PARSE', 'Could not parse AGP/Gradle/Kotlin versions. Pin standard plugin declarations and wrapper distributionUrl.')
        co = project_info['compileOptions']
        if co.get('sourceCompatibility') and co.get('targetCompatibility') and co['sourceCompatibility'] != co['targetCompatibility']:
            fail('JAVA_TARGET_MISMATCH', 'Java sourceCompatibility and targetCompatibility differ. Set both to the same supported Java level in app/build.gradle.')
        if co.get('jvmTarget') and co.get('targetCompatibility') and co['jvmTarget'] != co['targetCompatibility']:
            fail('KOTLIN_JVM_MISMATCH', 'Kotlin jvmTarget differs from Java targetCompatibility. Align Kotlin and Java bytecode targets in app/build.gradle.')
        selected = CFG.get('packageId')
        if selected and project_info['applicationId'] and selected != project_info['applicationId']:
            warn('PACKAGE_ID_MISMATCH', f"WyBuild package ID {selected} differs from committed Android applicationId {project_info['applicationId']}. The committed Android applicationId is retained; update WyBuild settings if this is unintended.")
    if not manifest.exists(): fail('ANDROID_MANIFEST_MISSING', 'Committed android/ is missing app/src/main/AndroidManifest.xml. Restore the app manifest.')

# Scan source for permission-related API use; suggestions never silently grant permissions.
source_roots = [ROOT / 'src', ROOT / 'app', ROOT / 'www']
patterns = {
 'RECORD_AUDIO': r'getUserMedia|MediaRecorder|AudioRecord',
 'ACCESS_FINE_LOCATION': r'geolocation|getCurrentPosition|watchPosition|FusedLocationProvider',
 'POST_NOTIFICATIONS': r'Notification\s*\(|PushNotifications|LocalNotifications',
 'CAMERA': r'getUserMedia[^\n]{0,200}video|Camera\.getPhoto|CameraX|android\.hardware\.camera',
 'BLUETOOTH_CONNECT': r'BluetoothDevice|BluetoothGatt|requestDevice\s*\(',
 'BLUETOOTH_SCAN': r'BluetoothLeScanner|startScan\s*\(|requestLEScan',
 'READ_CONTACTS': r'ContactsContract|READ_CONTACTS',
 'READ_CALENDAR': r'CalendarContract|READ_CALENDAR',
 'READ_MEDIA_IMAGES': r'READ_MEDIA_IMAGES|MediaStore\.Images',
 'READ_MEDIA_VIDEO': r'READ_MEDIA_VIDEO|MediaStore\.Video',
 'READ_MEDIA_AUDIO': r'READ_MEDIA_AUDIO|MediaStore\.Audio',
}
detected = set()
for base in source_roots:
    if not base.exists(): continue
    for p in base.rglob('*'):
        if not p.is_file() or p.suffix.lower() not in ('.js','.jsx','.ts','.tsx','.java','.kt','.xml'): continue
        if any(x in p.parts for x in ('node_modules','build','dist')): continue
        try: content = p.read_text(encoding='utf-8', errors='ignore')
        except OSError: continue
        for permission, pattern in patterns.items():
            if re.search(pattern, content): detected.add(permission)
# Security checks are intentionally conservative: no mixed-content opt-in, and no committed release secrets.
for base in [ROOT/'android', ROOT/'src']:
    if not base.exists(): continue
    for p in base.rglob('*'):
        if not p.is_file() or p.suffix.lower() not in ('.java','.kt','.xml','.gradle','.kts','.js','.ts','.tsx'): continue
        try: content = p.read_text(encoding='utf-8', errors='ignore')
        except OSError: continue
        if re.search(r'allowMixedContent\s*(?:=|:)\s*true|setAllowFileAccessFromFileURLs\s*\(\s*true\s*\)|MIXED_CONTENT_ALWAYS_ALLOW', content):
            fail('WEBVIEW_MIXED_CONTENT', f'{p.relative_to(ROOT)} enables unsafe WebView mixed/file-origin content. Remove allowMixedContent / file-URL access; use HTTPS and a scoped content provider.')

selected_permissions = set(CFG.get('androidPermissions') or [])
selected_features = set(CFG.get('nativeFeatures') or [])
PERMISSION_CATALOGUE = {
 'RECORD_AUDIO': {'minSdk':1,'maxSdk':None,'runtime':True,'feature':'microphone / audio recording','playPolicy':'Declare only when recording or microphone capture is user-facing; provide prominent disclosure.'},
 'CAMERA': {'minSdk':1,'maxSdk':None,'runtime':True,'feature':'camera capture','playPolicy':'Declare only for camera functionality; camera hardware must remain optional.'},
 'ACCESS_FINE_LOCATION': {'minSdk':1,'maxSdk':None,'runtime':True,'feature':'precise geolocation','playPolicy':'Background location requires separate policy review and declaration.'},
 'ACCESS_COARSE_LOCATION': {'minSdk':1,'maxSdk':None,'runtime':True,'feature':'approximate geolocation','playPolicy':'Request only when location is a user-visible feature.'},
 'POST_NOTIFICATIONS': {'minSdk':33,'maxSdk':None,'runtime':True,'feature':'notifications / push','playPolicy':'Explain notification purpose in the runtime prompt.'},
 'BLUETOOTH_CONNECT': {'minSdk':31,'maxSdk':None,'runtime':True,'feature':'Bluetooth device connection','playPolicy':'Use nearby-device access only for an explicit user feature.'},
 'BLUETOOTH_SCAN': {'minSdk':31,'maxSdk':None,'runtime':True,'feature':'Bluetooth discovery','playPolicy':'Declare neverForLocation only when scans are not used to derive location.'},
 'READ_CONTACTS': {'minSdk':1,'maxSdk':None,'runtime':True,'feature':'full address-book access','playPolicy':'Prefer Android system contact picker to avoid broad access.'},
 'READ_CALENDAR': {'minSdk':1,'maxSdk':None,'runtime':True,'feature':'calendar read','playPolicy':'Request only if reading existing calendar entries is essential.'},
 'READ_MEDIA_IMAGES': {'minSdk':33,'maxSdk':None,'runtime':True,'feature':'media image library','playPolicy':'Prefer Android photo picker for one-off selection.'},
 'READ_MEDIA_VIDEO': {'minSdk':33,'maxSdk':None,'runtime':True,'feature':'media video library','playPolicy':'Prefer Android photo picker for one-off selection.'},
 'READ_MEDIA_AUDIO': {'minSdk':33,'maxSdk':None,'runtime':True,'feature':'media audio library','playPolicy':'Avoid broad media access when SAF or picker suffices.'},
 'VIBRATE': {'minSdk':1,'maxSdk':None,'runtime':False,'feature':'vibration / haptics','playPolicy':'Normal install-time permission; use only for clear user feedback.'},
 'USE_BIOMETRIC': {'minSdk':28,'maxSdk':None,'runtime':False,'feature':'biometric authentication','playPolicy':'Local authentication only; explain the protected content.'},
 'NEARBY_WIFI_DEVICES': {'minSdk':33,'maxSdk':None,'runtime':True,'feature':'nearby Wi-Fi device discovery','playPolicy':'Request only when a nearby Wi-Fi device feature is user-facing.'},
 'MODIFY_AUDIO_SETTINGS': {'minSdk':1,'maxSdk':None,'runtime':False,'feature':'audio routing/settings','playPolicy':'Use only for explicit audio routing or processing features.'},
 'INTERNET': {'minSdk':1,'maxSdk':None,'runtime':False,'feature':'network access','playPolicy':'Install-time permission.'},
 'ACCESS_NETWORK_STATE': {'minSdk':1,'maxSdk':None,'runtime':False,'feature':'connectivity status','playPolicy':'Install-time permission.'},
}

apk = Path(sys.argv[1]) if len(sys.argv) > 1 else None
target_sdk = int(sys.argv[2]) if len(sys.argv) > 2 else 0
allow16 = str(sys.argv[3]).lower() == 'true' if len(sys.argv) > 3 else False

for permission in sorted(detected - selected_permissions):
    warn('PERMISSION_SUGGESTION', f"Detected API use that may require {permission}; review WyBuild > Android permissions and explicitly select it if required. No permission was added automatically.")



# APK inspection: every packaged ELF library, not only app-owned native code.
if apk and apk.exists():
    with zipfile.ZipFile(apk) as z:
        names = set(z.namelist())
        for name in sorted(names):
            lower = name.lower()
            if lower.endswith(('.jks','.keystore','.p12','.pfx')) or lower.endswith('/.env') or 'service-account' in lower or 'service_account' in lower:
                fail('PACKAGED_SECRET', f'Potential private credential {name} is packaged in the APK. Remove it from web assets and rebuild; use GitHub/Vercel secrets or a backend service account.')
            if name.startswith('assets/public/') and lower.endswith(('.json','.js','.txt','.env')):
                try: payload = z.read(name)[:2000000].decode('utf-8', errors='ignore')
                except Exception: payload = ''
                if '-----BEGIN PRIVATE KEY-----' in payload or re.search(r'"type"\s*:\s*"service_account"', payload) or re.search(r'(?i)(?:api[_-]?secret|private[_-]?key)\s*[:=]\s*[A-Za-z0-9_./+=-]{24,}', payload):
                    fail('PACKAGED_SECRET_CONTENT', f'{name} contains a private-key or secret-like value. Remove credentials from client assets and use a backend secret store.')
        native = sorted(n for n in names if n.startswith('lib/') and n.endswith('.so'))
        check_duplicate_classes(z)
        perm_file = OUT / 'apk-permissions.txt'
        packaged_permissions = sorted(set(re.findall(r"uses-permission:\s*name='([^']+)'", perm_file.read_text(errors='replace')))) if perm_file.exists() else []
        approved = {'android.permission.INTERNET','android.permission.ACCESS_NETWORK_STATE','android.permission.VIBRATE','android.permission.WAKE_LOCK','android.permission.RECEIVE_BOOT_COMPLETED','android.permission.FOREGROUND_SERVICE'}
        approved.update(p if '.' in p else 'android.permission.' + p for p in selected_permissions)
        feature_permission_allow = {
          'camera': {'android.permission.CAMERA'}, 'microphone': {'android.permission.RECORD_AUDIO'},
          'location': {'android.permission.ACCESS_FINE_LOCATION','android.permission.ACCESS_COARSE_LOCATION'},
          'notifications': {'android.permission.POST_NOTIFICATIONS','android.permission.RECEIVE_BOOT_COMPLETED'},
          'push': {'android.permission.POST_NOTIFICATIONS','android.permission.RECEIVE_BOOT_COMPLETED','android.permission.WAKE_LOCK'},
          'biometric': {'android.permission.USE_BIOMETRIC'}, 'bluetooth': {'android.permission.BLUETOOTH','android.permission.BLUETOOTH_ADMIN','android.permission.BLUETOOTH_CONNECT','android.permission.BLUETOOTH_SCAN'},
          'contacts': {'android.permission.READ_CONTACTS'}, 'calendar': {'android.permission.READ_CALENDAR'},
          # Opt-in native features whose permissions capacitor-finalize.py / plugin manifests declare.
          'reminders': {'android.permission.POST_NOTIFICATIONS','android.permission.VIBRATE','android.permission.RECEIVE_BOOT_COMPLETED'},
          'localnotifications': {'android.permission.POST_NOTIFICATIONS','android.permission.VIBRATE','android.permission.RECEIVE_BOOT_COMPLETED'},
          'playbilling': {'com.android.vending.BILLING'},
          'networkstatus': {'android.permission.ACCESS_NETWORK_STATE'},
          'haptics': {'android.permission.VIBRATE'},
        }
        for feature in selected_features: approved.update(feature_permission_allow.get(feature, set()))
        for permission in sorted(set(packaged_permissions) - approved):
            warn('UNMAPPED_PACKAGED_PERMISSION', f"APK declares {permission}, but WyBuild could not trace it to a selected feature or known base dependency. Identify the plugin/manifest declaration and either select the matching feature with a Play-policy justification or remove the dependency/permission.")
        badging_file = OUT / 'apk-badging.txt'
        if badging_file.exists():
            badging = badging_file.read_text(errors='replace')
            package_match = re.search(r"package: name='([^']+)' versionCode='([^']+)' versionName='([^']*)'", badging)
            if package_match:
                project_info['apkPackageId'] = package_match.group(1)
                project_info['apkVersionCode'] = package_match.group(2)
                project_info['apkVersionName'] = package_match.group(3)
                expected_package = project_info.get('applicationId') or CFG.get('packageId')
                if expected_package and expected_package != project_info['apkPackageId']:
                    fail('APK_PACKAGE_MISMATCH', f"Built APK package {project_info['apkPackageId']} differs from expected committed/configured package {expected_package}. Align applicationId, namespace, Firebase and WyBuild package settings.")
            if 'application-debuggable' in badging:
                fail('RELEASE_DEBUGGABLE', 'Release APK is marked debuggable. Ensure the release buildType sets debuggable false and rebuild.')
        manifest_dump = OUT / 'apk-manifest-tree.txt'
        if manifest_dump.exists():
            manifest_text = manifest_dump.read_text(errors='replace')
            if re.search(r'android:usesCleartextTraffic[^\n]*=true', manifest_text):
                fail('CLEAR_TEXT_TRAFFIC', 'APK manifest enables general cleartext traffic. Remove usesCleartextTraffic=true; only explicit loopback-only network security exceptions are permitted.')
        for entry in native:
            data = z.read(entry)
            minimum = elf_min_alignment(entry, data)
            if minimum is None: continue
            libs.append({'path':entry,'minLoadAlignment':minimum,'sha256':hashlib.sha256(data).hexdigest()})
            if minimum < 16384:
                msg=f'{entry} has {minimum}-byte PT_LOAD alignment. Rebuild this dependency with NDK r28+ or -Wl,-z,max-page-size=16384.'
                if target_sdk >= 35 and not allow16: fail('PAGE_SIZE_16K', msg)
                else: warn('PAGE_SIZE_16K', msg + (' Explicit allow16kPageSizeOverride=true is active; Play may still reject this artifact.' if target_sdk >= 35 and allow16 else ''))
        if native and not any(n.startswith('lib/arm64-v8a/') for n in native):
            fail('NO_ARM64', 'APK contains native libraries but no arm64-v8a ABI. Enable arm64-v8a and rebuild.')
        wanted = [x.strip() for x in (OUT/'native-libs.txt').read_text().splitlines() if x.strip()] if (OUT/'native-libs.txt').exists() else []
        abis = set(CFG.get('abiFilters') or ['arm64-v8a'])
        for lib in wanted:
            for abi in abis:
                if f'lib/{abi}/lib{lib}.so' not in names:
                    fail('MISSING_NATIVE_LIB', f'Native library lib{lib}.so is missing for ABI {abi}. Check CMake target, abiFilters and packagingOptions.')
        if (OUT/'uses-cpp-shared.txt').exists() and (OUT/'uses-cpp-shared.txt').read_text().strip().lower() == 'true':
            for abi in abis:
                if any(n.startswith(f'lib/{abi}/') for n in native) and f'lib/{abi}/libc++_shared.so' not in names:
                    fail('MISSING_LIBCXX', f'libc++_shared.so is missing for ABI {abi}, but STL is c++_shared. Package the matching NDK runtime.')

size = None
if apk and apk.exists():
    size = size_metrics(apk)
    tree_file = OUT / 'apk-manifest-tree.txt'
    check_large_screen(tree_file.read_text(errors='replace') if tree_file.exists() else '', target_sdk)
elif manifest.exists():
    check_large_screen(manifest.read_text(errors='replace'), 36)
check_broad_media(set(selected_permissions) | set(packaged_permissions))

report = {'size':size,'schemaVersion':1,'project':project_info,'permissions':[{'name':p,'catalogue':PERMISSION_CATALOGUE.get(p, {'minSdk':None,'maxSdk':None,'runtime':None,'feature':'explicitly selected','playPolicy':'Review this permission in Play Console.'})} for p in sorted(selected_permissions)],'packagedPermissions':packaged_permissions if apk and apk.exists() else [],'detectedPermissionSuggestions':sorted(detected),'nativeLibraries':libs,'warnings':warnings,'errors':errors,'patches':patches}
OUT.mkdir(exist_ok=True)
(OUT/'android-quality-report.json').write_text(json.dumps(report,indent=2)+'\n')
if errors: sys.exit(2)
print('WyBuild Android quality inspection completed.')
