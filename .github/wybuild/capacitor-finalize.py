#!/usr/bin/env python3
"""Apply WyBuild signing, permissions and optional Firebase configuration to a generated Capacitor Android project."""
import json, os, re, shutil, sys
from pathlib import Path

ALIGN_ONLY = '--align-sdk' in sys.argv
project = Path([a for a in sys.argv[1:] if not a.startswith('--')][0]).resolve()
config = json.loads(os.environ.get('TWA_CONFIG', '{}') or '{}')
manifest = project / 'app/src/main/AndroidManifest.xml'
def pick_gradle(base):
    return base.with_name(base.name + '.kts') if not base.exists() and base.with_name(base.name + '.kts').exists() else base
gradle = pick_gradle(project / 'app/build.gradle')
root_gradle = pick_gradle(project / 'build.gradle')
KTS = gradle.name.endswith('.kts')
ks = Path(os.environ.get('WB_KEYSTORE_PATH', ''))

# ---- Google Play baseline: compileSdk/targetSdk 36 with a compatible AGP and Gradle wrapper.
PLAY_SDK = 36
# AGP minor -> (AGP to write when bumping, minimum Gradle wrapper)
AGP_BUMP = '8.9.1'
AGP_MIN_GRADLE = {9: '8.11.1', 10: '8.11.1', 11: '8.13', 12: '8.13', 13: '8.13'}
SDK_FIX = 'Set compileSdk = 36 and targetSdk = 36, use Android Gradle Plugin 8.9.1+ and Gradle wrapper 8.11.1+ in the committed android/ project, then rebuild.'

def version_tuple(v):
    return tuple(int(x) for x in re.findall(r'\d+', v)[:3]) + (0,) * (3 - len(re.findall(r'\d+', v)[:3]))

def align_sdk(base):
    """Raise standard literal SDK/AGP/wrapper declarations. All edits are computed first and written only if every one is safe."""
    texts, changed, notes = {}, set(), []
    def read(rel):
        f = base / rel
        if f not in texts and f.is_file():
            texts[f] = f.read_text(encoding='utf-8')
        return texts.get(f)
    def sub(rel, pattern, replacement):
        old = read(rel)
        if old is None: return 0
        new, n = re.subn(pattern, replacement, old)
        if new != old:
            texts[base / rel] = new; changed.add(base / rel)
        return n
    app_files = [r for r in ('app/build.gradle', 'app/build.gradle.kts') if (base / r).is_file()]
    if not app_files: return []
    app_rel = app_files[0]
    app_text = read(app_rel)
    var_text = read('variables.gradle') or ''
    for key in ('compileSdk', 'targetSdk'):
        decl = re.search(r'(?m)^[ \t]*' + key + r'(?:Version)?(?![A-Za-z])[ \t]*(?:=|\(|[ \t])[ \t]*([^\n/]+)', app_text)
        if not decl:
            notes.append(f'warning:Could not find {key} in {app_rel}; the built APK is still checked for target API 36.')
            continue
        value = decl.group(1).strip().rstrip(')').strip()
        if value.isdigit():
            if int(value) < PLAY_SDK:
                sub(app_rel, r'(?m)^([ \t]*' + key + r'(?:Version)?(?![A-Za-z])[ \t]*(?:=[ \t]*|\([ \t]*|[ \t]+))\d+', lambda m: m.group(1) + str(PLAY_SDK))
                notes.append(f'notice:{app_rel}: {key} {value} -> {PLAY_SDK}')
            continue
        name = key + 'Version'
        found = re.search(r'\b' + name + r'\s*=\s*(\d+)', var_text)
        if name in value and found:
            if int(found.group(1)) < PLAY_SDK:
                sub('variables.gradle', r'(\b' + name + r'\s*=\s*)\d+', lambda m: m.group(1) + str(PLAY_SDK))
                notes.append(f'notice:variables.gradle: {name} {found.group(1)} -> {PLAY_SDK}')
        else:
            notes.append(f'warning:{key} in {app_rel} is an expression WyBuild cannot resolve ({value}); make sure it evaluates to {PLAY_SDK}+.')
    # Android Gradle Plugin: classpath, plugins DSL or version catalog.
    agp_sources = [
        (r, p) for r in ('build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts')
        for p in (r'(com\.android\.tools\.build:gradle:)([0-9][0-9A-Za-z.\-]*)',
                  r'(com\.android\.(?:application|library)["\']\)?\s+version\s+["\'])([0-9][0-9A-Za-z.\-]*)')
    ]
    catalog = read('gradle/libs.versions.toml')
    if catalog:
        ref = re.search(r'(?:com\.android\.application|com\.android\.tools\.build:gradle)"[^\n}]*version\.ref\s*=\s*"([\w.\-]+)"', catalog)
        if ref:
            agp_sources.append(('gradle/libs.versions.toml', r'(?m)^(\s*' + re.escape(ref.group(1)) + r'\s*=\s*")([0-9][0-9A-Za-z.\-]*)'))
    found_agp = []
    for rel, pattern in agp_sources:
        text = read(rel)
        if text:
            found_agp += [(rel, pattern, m.group(2)) for m in re.finditer(pattern, text)]
    effective = None
    for rel, pattern, current in found_agp:
        v = version_tuple(current)
        if v[0] != 8 or v[1] > 13:
            raise SystemExit(f'AGP_UNSUPPORTED: {rel} uses Android Gradle Plugin {current}; WyBuild builds API 36 with AGP 8.9-8.13. {SDK_FIX}')
        if v < (8, 9, 0):
            sub(rel, pattern, lambda m: m.group(1) + AGP_BUMP if version_tuple(m.group(2)) < (8, 9, 0) else m.group(0))
            notes.append(f'notice:{rel}: Android Gradle Plugin {current} -> {AGP_BUMP}')
            v = version_tuple(AGP_BUMP)
        effective = max(effective or v, v)
    if not found_agp:
        notes.append('warning:Could not read the Android Gradle Plugin version; compileSdk 36 needs AGP 8.9.1+.')
    wrapper = 'gradle/wrapper/gradle-wrapper.properties'
    wtext = read(wrapper)
    wm = re.search(r'gradle-([0-9.]+)-(?:bin|all)\.zip', wtext or '')
    if effective and wm:
        need = AGP_MIN_GRADLE[effective[1]]
        if version_tuple(wm.group(1)) < version_tuple(need):
            if re.search(r'(?m)^\s*distributionSha256Sum\s*=', wtext):
                raise SystemExit(f'GRADLE_UNSUPPORTED: Gradle {wm.group(1)} is older than {need}, and the wrapper pins distributionSha256Sum, which WyBuild will not remove or invent. Run ./gradlew wrapper --gradle-version {need} locally and commit the result.')
            sub(wrapper, r'gradle-[0-9.]+-(bin|all)\.zip', lambda m: f'gradle-{need}-{m.group(1)}.zip')
            notes.append(f'notice:{wrapper}: Gradle {wm.group(1)} -> {need}')
    for f in changed:
        f.write_text(texts[f], encoding='utf-8')
    for note in notes:
        level, message = note.split(':', 1)
        print(f'::{level}::WyBuild API {PLAY_SDK} alignment: {message}')
    return [n.split(':', 1)[1] for n in notes if n.startswith('notice:')]

sdk_patches = align_sdk(project)
if ALIGN_ONLY:
    sys.exit(0)

def add_permissions(path, names):
    txt = path.read_text(encoding='utf-8')
    existing = set(re.findall(r'<uses-permission[^>]+android:name="([^"]+)"', txt))
    insert = []
    for name in names:
        if name and name not in existing:
            insert.append(f'    <uses-permission android:name="{name}" />')
    # Camera/mic/location remain optional hardware so apps are not excluded from tablets or devices without them.
    if 'android.permission.CAMERA' in names and 'android.hardware.camera.any' not in txt:
        insert.append('    <uses-feature android:name="android.hardware.camera.any" android:required="false" />')
    if 'android.permission.RECORD_AUDIO' in names and 'android.hardware.microphone' not in txt:
        insert.append('    <uses-feature android:name="android.hardware.microphone" android:required="false" />')
    if 'android.permission.ACCESS_FINE_LOCATION' in names and 'android.hardware.location.gps' not in txt:
        insert.append('    <uses-feature android:name="android.hardware.location.gps" android:required="false" />')
    if any(p in names for p in ('android.permission.BLUETOOTH_CONNECT','android.permission.BLUETOOTH_SCAN')) and 'android.hardware.bluetooth' not in txt:
        insert.append('    <uses-feature android:name="android.hardware.bluetooth" android:required="false" />')
    if 'android.permission.NFC' in names and 'android.hardware.nfc' not in txt:
        insert.append('    <uses-feature android:name="android.hardware.nfc" android:required="false" />')
    if insert:
        txt = txt.replace('<manifest', '<manifest', 1)
        pos = txt.find('>', txt.find('<manifest')) + 1
        txt = txt[:pos] + '\n' + '\n'.join(insert) + txt[pos:]
        path.write_text(txt, encoding='utf-8')

# Manifest hardening: explicit exported flags, no general cleartext, and backup disabled by default.
# Existing project values are inspected; an explicit loopback exception must be requested in WyBuild settings.
if manifest.exists():
    import xml.etree.ElementTree as ET
    ET.register_namespace('android', 'http://schemas.android.com/apk/res/android')
    ANDROID = '{http://schemas.android.com/apk/res/android}'
    try:
        tree = ET.parse(manifest); root = tree.getroot(); app = root.find('application')
        if app is None: raise SystemExit('AndroidManifest.xml has no <application> element; restore a valid Android app manifest.')
        allow_loopback = config.get('allowLoopbackCleartext') is True
        nsc_name = app.get(ANDROID + 'networkSecurityConfig')
        nsc_path = project / 'app/src/main/res/xml/wybuild_network_security_config.xml'
        if nsc_name:
            resolved = project / 'app/src/main/res/xml' / (nsc_name.rsplit('/',1)[-1] + '.xml') if nsc_name.startswith('@xml/') else None
            if resolved and resolved.exists():
                nsc_text = resolved.read_text(encoding='utf-8', errors='replace')
                if 'cleartextTrafficPermitted="true"' in nsc_text:
                    if re.search(r'<base-config[^>]*cleartextTrafficPermitted="true"', nsc_text):
                        raise SystemExit('Existing networkSecurityConfig enables cleartext in base-config for all hosts. Use an HTTPS-only base-config and, only if needed, a separate loopback-only domain-config.')
                    domains = re.findall(r'<domain[^>]*>([^<]+)</domain>', nsc_text)
                    if not allow_loopback or not domains or any(d.strip().lower() not in {'localhost','127.0.0.1','10.0.2.2','::1'} for d in domains):
                        raise SystemExit('Existing networkSecurityConfig enables cleartext outside an explicitly selected loopback-only policy. Remove cleartextTrafficPermitted=true or select the loopback-only exception and limit domains to localhost/127.0.0.1/10.0.2.2.')
        else:
            nsc_path.parent.mkdir(parents=True, exist_ok=True)
            if allow_loopback:
                nsc = """<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false" />
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">localhost</domain>
    <domain includeSubdomains="false">127.0.0.1</domain>
    <domain includeSubdomains="false">10.0.2.2</domain>
  </domain-config>
</network-security-config>
"""
            else:
                nsc = '<?xml version="1.0" encoding="utf-8"?>\n<network-security-config><base-config cleartextTrafficPermitted="false" /></network-security-config>\n'
            nsc_path.write_text(nsc, encoding='utf-8')
            app.set(ANDROID + 'networkSecurityConfig', '@xml/wybuild_network_security_config')
            print('::notice::WyBuild patch: added HTTPS-only Android network security config' + (' with loopback-only exception' if allow_loopback else ''))
        if app.get(ANDROID + 'usesCleartextTraffic') == 'true' and not allow_loopback:
            raise SystemExit('AndroidManifest.xml enables usesCleartextTraffic=true. Remove it; standalone WyBuild apps require HTTPS unless the explicit loopback-only setting is enabled.')
        app.set(ANDROID + 'usesCleartextTraffic', 'false')
        app.set(ANDROID + 'allowBackup', 'true' if config.get('allowBackup') is True else 'false')
        res_xml = project / 'app/src/main/res/xml'; res_xml.mkdir(parents=True, exist_ok=True)
        if config.get('allowBackup') is not True:
            (res_xml / 'wybuild_backup_rules.xml').write_text('<?xml version="1.0" encoding="utf-8"?>\n<full-backup-content><exclude domain="root" path="." /></full-backup-content>\n', encoding='utf-8')
            (res_xml / 'wybuild_data_extraction_rules.xml').write_text('<?xml version="1.0" encoding="utf-8"?>\n<data-extraction-rules><cloud-backup disableIfNoEncryptionCapabilities="true"><exclude domain="root" path="." /></cloud-backup><device-transfer><exclude domain="root" path="." /></device-transfer></data-extraction-rules>\n', encoding='utf-8')
            app.set(ANDROID + 'fullBackupContent', '@xml/wybuild_backup_rules')
            app.set(ANDROID + 'dataExtractionRules', '@xml/wybuild_data_extraction_rules')
        for tag in ('activity','activity-alias','service','receiver','provider'):
            for component in app.findall(tag):
                if component.get(ANDROID + 'exported') is None:
                    component.set(ANDROID + 'exported', 'true' if component.find('intent-filter') is not None else 'false')
        tree.write(manifest, encoding='utf-8', xml_declaration=True)
    except ET.ParseError as exc:
        raise SystemExit(f'AndroidManifest.xml is not valid XML: {exc}')

permissions = set(config.get('androidPermissions') or [])
if config.get('enableNotifications') or any(f in (config.get('nativeFeatures') or []) for f in ('reminders', 'push', 'localnotifications')):
    permissions.add('POST_NOTIFICATIONS')
permission_aliases = {
 'CAMERA':'android.permission.CAMERA','RECORD_AUDIO':'android.permission.RECORD_AUDIO',
 'ACCESS_FINE_LOCATION':'android.permission.ACCESS_FINE_LOCATION','ACCESS_COARSE_LOCATION':'android.permission.ACCESS_COARSE_LOCATION',
 'POST_NOTIFICATIONS':'android.permission.POST_NOTIFICATIONS','VIBRATE':'android.permission.VIBRATE',
 'READ_CONTACTS':'android.permission.READ_CONTACTS','WRITE_CONTACTS':'android.permission.WRITE_CONTACTS',
 'READ_CALENDAR':'android.permission.READ_CALENDAR','WRITE_CALENDAR':'android.permission.WRITE_CALENDAR',
 'READ_MEDIA_IMAGES':'android.permission.READ_MEDIA_IMAGES','READ_MEDIA_VIDEO':'android.permission.READ_MEDIA_VIDEO',
 'READ_MEDIA_AUDIO':'android.permission.READ_MEDIA_AUDIO','BLUETOOTH_CONNECT':'android.permission.BLUETOOTH_CONNECT',
 'BLUETOOTH_SCAN':'android.permission.BLUETOOTH_SCAN','NFC':'android.permission.NFC',
 'ACTIVITY_RECOGNITION':'android.permission.ACTIVITY_RECOGNITION','BODY_SENSORS':'android.permission.BODY_SENSORS',
 'USE_BIOMETRIC':'android.permission.USE_BIOMETRIC','SCHEDULE_EXACT_ALARM':'android.permission.SCHEDULE_EXACT_ALARM',
 'INTERNET':'android.permission.INTERNET','ACCESS_NETWORK_STATE':'android.permission.ACCESS_NETWORK_STATE',
}
names = [permission_aliases.get(p, p if p.startswith('android.permission.') else ('android.permission.' + p if re.fullmatch(r'[A-Z][A-Z0-9_]*', p) else '')) for p in permissions]
if 'android.permission.ACCESS_FINE_LOCATION' in names and 'android.permission.ACCESS_COARSE_LOCATION' not in names: names.append('android.permission.ACCESS_COARSE_LOCATION')
if {'BLUETOOTH_CONNECT','BLUETOOTH_SCAN'} & permissions and manifest.exists():
    _mt = manifest.read_text(encoding='utf-8')
    _legacy = []
    if not re.search(r'android\.permission\.BLUETOOTH\b', _mt): _legacy.append('    <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />')
    if 'android.permission.BLUETOOTH_ADMIN' not in _mt: _legacy.append('    <uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />')
    if _legacy:
        _pos = _mt.find('>', _mt.find('<manifest')) + 1
        _mt = _mt[:_pos] + '\n' + '\n'.join(_legacy) + _mt[_pos:]
        manifest.write_text(_mt, encoding='utf-8')
if 'biometric' in (config.get('nativeFeatures') or []): names.append('android.permission.USE_BIOMETRIC')
if 'reminders' in (config.get('nativeFeatures') or []): names += ['android.permission.POST_NOTIFICATIONS','android.permission.VIBRATE']
_selected_features = set(config.get('nativeFeatures') or [])
# Selected features must actually be usable on a device: declare the permissions their plugins need.
if _selected_features & {'localnotifications', 'push'}: names += ['android.permission.POST_NOTIFICATIONS', 'android.permission.VIBRATE']
if 'haptics' in _selected_features: names.append('android.permission.VIBRATE')
if 'playbilling' in _selected_features: names.append('com.android.vending.BILLING')
if 'networkstatus' in _selected_features: names.append('android.permission.ACCESS_NETWORK_STATE')
if manifest.exists(): add_permissions(manifest, sorted(set(names)))
if 'BLUETOOTH_SCAN' in permissions and not ({'ACCESS_FINE_LOCATION','ACCESS_COARSE_LOCATION'} & permissions) and manifest.exists():
    _mt = manifest.read_text(encoding='utf-8')
    _scan = re.search(r'<uses-permission\b(?=[^>]*android:name="android.permission.BLUETOOTH_SCAN")[^>]*/?>', _mt)
    if _scan and 'usesPermissionFlags' not in _scan.group(0):
        _replacement = _scan.group(0).replace('/>', 'android:usesPermissionFlags="neverForLocation" />')
        _mt = _mt[:_scan.start()] + _replacement + _mt[_scan.end():]
        manifest.write_text(_mt, encoding='utf-8')

# Native DownloadManager + MediaStore bridge. APK/AAB/ZIP downloads are placed in the
# public Downloads/WyBuild subfolders without MANAGE_EXTERNAL_STORAGE. Text exports use MediaStore.
java_root = project / 'app/src/main/java'
if java_root.exists():
    for main_activity in sorted([*java_root.rglob('MainActivity.java'), *java_root.rglob('MainActivity.kt')]):
        source = main_activity.read_text(encoding='utf-8')
        package_match = re.search(r'^package\s+([\w.]+)\s*;?', source, re.M)
        if not package_match:
            continue
        package_name = package_match.group(1)
        plugin_dir = java_root / Path(*package_name.split('.')) / 'wybuild'
        plugin_dir.mkdir(parents=True, exist_ok=True)
        plugin_file = plugin_dir / 'WyBuildDownloadsPlugin.java'
        plugin_source = r"""package __PACKAGE__.wybuild;

import android.app.DownloadManager;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "WyBuildDownloads")
public class WyBuildDownloadsPlugin extends Plugin {
  private String folderFor(String category) {
    if ("apk".equals(category) || "aab".equals(category)) return "WyBuild/Builds/Installers";
    if ("archive".equals(category)) return "WyBuild/Builds/Archives";
    if ("log".equals(category)) return "WyBuild/Builds/Logs";
    return "WyBuild/Downloads";
  }
  @PluginMethod public void enqueue(PluginCall call) {
    try {
      String raw = call.getString("url", "");
      Uri uri = Uri.parse(raw);
      if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getUserInfo() != null || uri.getHost() == null) { call.reject("A valid HTTPS download URL is required", "BAD_DOWNLOAD_URL"); return; }
      String name = call.getString("filename", "download.bin").replaceAll("[^A-Za-z0-9._-]", "_");
      if (name.length() > 150) name = name.substring(0, 150);
      if (name.isEmpty() || ".".equals(name) || "..".equals(name)) name = "download.bin";
      String folder = folderFor(call.getString("category", "generic"));
      DownloadManager manager = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
      if (manager == null) { call.reject("Android Download Manager is unavailable", "DOWNLOAD_MANAGER_UNAVAILABLE"); return; }
      DownloadManager.Request request = new DownloadManager.Request(uri);
      request.setTitle(name);
      request.setDescription("WyBuild download");
      request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
      request.setAllowedOverMetered(true);
      request.setAllowedOverRoaming(true);
      // Android 10+: DownloadManager creates the public subfolders itself (java.io.File is blocked by scoped storage).
      // Android 9 and older would need WRITE_EXTERNAL_STORAGE, so keep the file in the app's own external folder instead.
      boolean publicDownloads = Build.VERSION.SDK_INT >= 29;
      if (publicDownloads) request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, folder + "/" + name);
      else request.setDestinationInExternalFilesDir(getContext(), Environment.DIRECTORY_DOWNLOADS, folder + "/" + name);
      String mime = call.getString("mimeType", "application/octet-stream");
      if (mime != null && mime.matches("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+")) request.setMimeType(mime);
      long id = manager.enqueue(request);
      JSObject out = new JSObject(); out.put("requestId", id); out.put("filename", name); out.put("folder", (publicDownloads ? "Downloads/" : "App files/Download/") + folder); out.put("status", "queued");
      call.resolve(out);
    } catch (Exception e) { call.reject("Android could not start this download", "DOWNLOAD_ENQUEUE_FAILED", e); }
  }
  @PluginMethod public void saveText(PluginCall call) {
    if (Build.VERSION.SDK_INT < 29) { call.reject("Public Downloads text export requires Android 10 or later", "SCOPED_STORAGE_UNAVAILABLE"); return; }
    Uri item = null;
    try {
      String name = call.getString("filename", "wybuild-log.txt").replaceAll("[^A-Za-z0-9._-]", "_");
      String content = call.getString("content", "");
      String folder = folderFor(call.getString("category", "log"));
      ContentValues values = new ContentValues();
      values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
      values.put(MediaStore.MediaColumns.MIME_TYPE, call.getString("mimeType", "text/plain"));
      values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + folder);
      values.put(MediaStore.MediaColumns.IS_PENDING, 1);
      item = getContext().getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
      if (item == null) throw new IllegalStateException("Android did not create the Downloads file");
      try (OutputStream stream = getContext().getContentResolver().openOutputStream(item)) {
        if (stream == null) throw new IllegalStateException("Could not open the Downloads file");
        stream.write(content.getBytes(StandardCharsets.UTF_8));
      }
      ContentValues ready = new ContentValues(); ready.put(MediaStore.MediaColumns.IS_PENDING, 0);
      getContext().getContentResolver().update(item, ready, null, null);
      JSObject out = new JSObject(); out.put("uri", item.toString()); out.put("filename", name); out.put("folder", "Downloads/" + folder); out.put("saved", true); call.resolve(out);
    } catch (Exception e) {
      if (item != null) try { getContext().getContentResolver().delete(item, null, null); } catch (Exception ignored) {}
      call.reject("Could not save the file to Android Downloads", "DOWNLOAD_SAVE_FAILED", e);
    }
  }
  @PluginMethod public void saveBase64(PluginCall call) {
    if (Build.VERSION.SDK_INT < 29) { call.reject("Public Downloads export requires Android 10 or later", "SCOPED_STORAGE_UNAVAILABLE"); return; }
    Uri item = null;
    try {
      String name = call.getString("filename", "download.bin").replaceAll("[^A-Za-z0-9._-]", "_");
      String encoded = call.getString("data", "");
      if (encoded.length() > 42000000) { call.reject("File is too large for an in-memory native export", "FILE_TOO_LARGE"); return; }
      byte[] bytes = Base64.decode(encoded, Base64.DEFAULT);
      String folder = folderFor(call.getString("category", "generic"));
      ContentValues values = new ContentValues();
      values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
      values.put(MediaStore.MediaColumns.MIME_TYPE, call.getString("mimeType", "application/octet-stream"));
      values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + folder);
      values.put(MediaStore.MediaColumns.IS_PENDING, 1);
      item = getContext().getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
      if (item == null) throw new IllegalStateException("Android did not create the Downloads file");
      try (OutputStream stream = getContext().getContentResolver().openOutputStream(item)) {
        if (stream == null) throw new IllegalStateException("Could not open the Downloads file");
        stream.write(bytes);
      }
      ContentValues ready = new ContentValues(); ready.put(MediaStore.MediaColumns.IS_PENDING, 0);
      getContext().getContentResolver().update(item, ready, null, null);
      JSObject out = new JSObject(); out.put("uri", item.toString()); out.put("filename", name); out.put("folder", "Downloads/" + folder); out.put("saved", true); call.resolve(out);
    } catch (Exception e) {
      if (item != null) try { getContext().getContentResolver().delete(item, null, null); } catch (Exception ignored) {}
      call.reject("Could not export file into Android Downloads", "DOWNLOAD_SAVE_FAILED", e);
    }
  }
  @PluginMethod public void status(PluginCall call) {
    Cursor cursor = null;
    try {
      long id = call.getData().optLong("requestId", -1L);
      if (id < 0) { call.reject("Invalid Download Manager request id", "BAD_DOWNLOAD_ID"); return; }
      DownloadManager manager = (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
      cursor = manager.query(new DownloadManager.Query().setFilterById(id));
      if (cursor == null || !cursor.moveToFirst()) { call.reject("Download record was not found", "DOWNLOAD_NOT_FOUND"); return; }
      int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
      int reason = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
      long bytes = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
      long total = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
      JSObject out = new JSObject(); out.put("status", status); out.put("reason", reason); out.put("bytesDownloaded", bytes); out.put("totalBytes", total); call.resolve(out);
    } catch (Exception e) { call.reject("Could not read Android download status", "DOWNLOAD_STATUS_FAILED", e); }
    finally { if (cursor != null) cursor.close(); }
  }
}
""".replace('__PACKAGE__', package_name)
        plugin_file.write_text(plugin_source, encoding='utf-8')
        import_line = 'import ' + package_name + '.wybuild.WyBuildDownloadsPlugin;'
        if import_line not in source:
            source = source.replace('import com.getcapacitor.BridgeActivity;', 'import com.getcapacitor.BridgeActivity;\n' + import_line)
        main_activity.write_text(source, encoding='utf-8')

# Native one-contact picker for Capacitor builds. ACTION_PICK returns only the chosen
# contact and does not require broad READ_CONTACTS access.
java_root = project / 'app/src/main/java'
if java_root.exists():
    main_activities = sorted([*java_root.rglob('MainActivity.java'), *java_root.rglob('MainActivity.kt')])
    if main_activities:
        main_activity = main_activities[0]
        source = main_activity.read_text(encoding='utf-8')
        package_match = re.search(r'^package\s+([\w.]+)\s*;?', source, re.M)
        if package_match:
            package_name = package_match.group(1)
            plugin_dir = java_root / Path(*package_name.split('.')) / 'wybuild'
            plugin_dir.mkdir(parents=True, exist_ok=True)
            plugin_file = plugin_dir / 'WyBuildContactsPlugin.java'
            plugin_source = """package __PACKAGE__.wybuild;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.ContactsContract;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = \"WyBuildContacts\")
public class WyBuildContactsPlugin extends Plugin {
  @PluginMethod public void pick(PluginCall call) {
    Intent intent = new Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI);
    try { startActivityForResult(call, intent, \"contactPicked\"); }
    catch (Exception e) { call.reject(\"No contacts app is available on this device\", \"PICKER_UNAVAILABLE\", e); }
  }
  @ActivityCallback private void contactPicked(PluginCall call, ActivityResult result) {
    if (call == null) return;
    if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
      call.reject(\"Contact selection cancelled\", \"CANCELLED\"); return;
    }
    Uri uri = result.getData().getData(); Cursor cursor = null;
    try {
      cursor = getContext().getContentResolver().query(uri, new String[]{ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME, ContactsContract.CommonDataKinds.Phone.NUMBER}, null, null, null);
      if (cursor == null || !cursor.moveToFirst()) { call.reject(\"Selected contact has no phone number\", \"EMPTY_CONTACT\"); return; }
      JSObject out = new JSObject(); out.put(\"name\", cursor.getString(0)); out.put(\"phone\", cursor.getString(1)); call.resolve(out);
    } catch (Exception e) { call.reject(\"Could not read the selected contact\", \"CONTACT_READ_FAILED\", e); }
    finally { if (cursor != null) cursor.close(); }
  }
}
""".replace('__PACKAGE__', package_name)
            plugin_file.write_text(plugin_source, encoding='utf-8')
            import_line = 'import ' + package_name + '.wybuild.WyBuildContactsPlugin;'
            if import_line not in source:
                source = source.replace('import com.getcapacitor.BridgeActivity;', 'import com.getcapacitor.BridgeActivity;\n' + import_line)
            main_activity.write_text(source, encoding='utf-8')

# Use the existing signing identity so updates remain installable over earlier WyBuild releases.
if not gradle.exists(): raise SystemExit(f'Expected Capacitor Gradle file is missing: {gradle}')
# Keep package/version metadata aligned with the WyBuild UI settings and ensure each default build is unique.
meta_path = Path(os.environ.get('GITHUB_WORKSPACE','')) / '.wybuild-out' / 'capacitor-meta.json'
meta = json.loads(meta_path.read_text(encoding='utf-8')) if meta_path.exists() else {}
gradle_text = gradle.read_text(encoding='utf-8')
# Deterministic R8/ABI/native-symbol configuration. Existing project declarations are patched in place,
# never replaced wholesale; each change is logged for the build summary.
patch_log = []
abi_filters = config.get('abiFilters') or ['arm64-v8a']
allowed_abis = {'arm64-v8a', 'armeabi-v7a', 'x86_64'}
if not isinstance(abi_filters, list) or not abi_filters or any(a not in allowed_abis for a in abi_filters):
    raise SystemExit('Invalid abiFilters. Choose one or more of arm64-v8a, armeabi-v7a, x86_64 in WyBuild Android build settings.')
# Ensure an ABI selection is explicit in the generated Gradle project; if a committed project already declares
# filters, preserve them and warn if they conflict rather than silently replacing the project's native ABI policy.
existing_abis = set(re.findall(r'["\'](arm64-v8a|armeabi-v7a|x86_64|x86)["\']', gradle_text))
if existing_abis and not set(abi_filters).issubset(existing_abis):
    print('::warning::WyBuild ABI selection differs from committed Gradle ABI filters. The committed Gradle ABI filters are retained; update app/build.gradle if the mismatch is unintended.')
    abi_filters = sorted(existing_abis & allowed_abis) or abi_filters
elif not existing_abis:
    ndk_block = ("ndk { abiFilters += listOf(" + ', '.join('"' + a + '"' for a in abi_filters) + ") }" if KTS
                 else "ndk { abiFilters " + ', '.join("'" + a + "'" for a in abi_filters) + " }")
    if re.search(r'defaultConfig\s*\{', gradle_text):
        gradle_text = re.sub(r'(defaultConfig\s*\{)', r'\1\n        ' + ndk_block, gradle_text, count=1)
        patch_log.append('Added ABI filters: ' + ', '.join(abi_filters))
# Generate keep rules for Capacitor plugin discovery and JNI/native entry points.
proguard = project / 'app/proguard-rules.pro'
keep = '''# WyBuild generated rules: Capacitor reflection and JNI entry points.
-keep class * extends com.getcapacitor.Plugin { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclasseswithmembernames,includedescriptorclasses class * { native <methods>; }
-keepclasseswithmembernames class * { native <methods>; }
-keep class **.BuildConfig { *; }
'''
old_keep = proguard.read_text(encoding='utf-8') if proguard.exists() else ''
if 'WyBuild generated rules' not in old_keep:
    proguard.write_text(old_keep.rstrip() + ('\n\n' if old_keep.strip() else '') + keep, encoding='utf-8')
    patch_log.append('Added Capacitor/JNI R8 keep rules')
# @capacitor-firebase/authentication ships a Facebook provider handler that references the Facebook SDK, which is an
# optional (compileOnly) dependency. When the app does not bundle that SDK, R8 fails with "Missing class com.facebook.*".
# The handler is only reached when the app calls the Facebook sign-in, so suppressing the warning is safe.
old_keep = proguard.read_text(encoding='utf-8') if proguard.exists() else ''
if 'WyBuild optional SDK rules' not in old_keep:
    optional = '''# WyBuild optional SDK rules: provider SDKs that Capacitor plugins reference but the app does not bundle.
-dontwarn com.facebook.**
-dontwarn com.google.android.gms.games.**
'''
    proguard.write_text(old_keep.rstrip() + ('\n\n' if old_keep.strip() else '') + optional, encoding='utf-8')
    patch_log.append('Added optional provider SDK R8 dontwarn rules (Facebook)')
minify = config.get('minifyEnabled', True) is not False
shrink = config.get('shrinkResources', True) is not False
build_types_match = re.search(r'buildTypes\s*\{', gradle_text)
release_match = None
if build_types_match:
    release_match = re.compile(r'(?:\brelease|(?:getByName|named)\(\s*"release"\s*\))\s*\{').search(gradle_text, build_types_match.end())
if release_match:
    # Update only buildTypes.release, not signingConfigs.release or product flavor blocks.
    start = release_match.end(); depth = 1; i = start
    while i < len(gradle_text) and depth:
        if gradle_text[i] == '{': depth += 1
        elif gradle_text[i] == '}': depth -= 1
        i += 1
    body = gradle_text[start:i-1]
    body = re.sub(r'(?m)^\s*(?:isMinifyEnabled|minifyEnabled|isShrinkResources|shrinkResources)\b[^\n]*$', '', body)
    body = re.sub(r'(?m)^\s*ndk\s*\{\s*debugSymbolLevel\s*=?\s*["\']FULL["\']\s*\}\s*$', '', body)
    shrunk = str(shrink and minify).lower()
    if KTS:
        lines = [f'isMinifyEnabled = {str(minify).lower()}', f'isShrinkResources = {shrunk}', 'ndk { debugSymbolLevel = "FULL" }']
        if 'proguard-rules.pro' not in body:
            lines.insert(2, 'proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")')
    else:
        lines = [f'minifyEnabled {str(minify).lower()}', f'shrinkResources {shrunk}', "ndk { debugSymbolLevel 'FULL' }"]
        if 'proguard-rules.pro' not in body:
            lines.insert(2, "proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'")
    body = body.rstrip() + ''.join('\n            ' + line for line in lines) + '\n        '
    gradle_text = gradle_text[:start] + body + gradle_text[i-1:]
    patch_log.append(f'Release R8 minify={minify}, resource shrinking={shrink and minify}; native debug symbols FULL')
else:
    print('::warning::No buildTypes.release block was found; WyBuild did not inject R8 settings or native debug symbols. Add android.buildTypes.release to app/build.gradle.')

if re.search(r'versionCode\s*=?\s*\d+', gradle_text):
    gradle_text = re.sub(r'versionCode\s*=?\s*\d+', f"versionCode {'= ' if KTS else ''}{int(meta.get('versionCode', 1))}", gradle_text, count=1)
if re.search(r'versionName\s*=?\s*[\"\'][^\"\']*[\"\']', gradle_text):
    gradle_text = re.sub(r'versionName\s*=?\s*[\"\'][^\"\']*[\"\']', f'versionName {"= " if KTS else ""}"{str(meta.get("versionName", "1.0.0"))}"', gradle_text, count=1)
gradle.write_text(gradle_text, encoding='utf-8')
patch_log = sdk_patches + patch_log
if patch_log:
    patch_report = Path(os.environ.get('GITHUB_WORKSPACE','')) / '.wybuild-out' / 'applied-patches.txt'
    patch_report.parent.mkdir(parents=True, exist_ok=True)
    patch_report.write_text('\n'.join(patch_log) + '\n', encoding='utf-8')
    for item in patch_log: print('::notice::WyBuild Android patch: ' + item)
ks_rel = os.path.relpath(ks, project).replace('\\','/')
props = project / 'wybuild-signing.properties'
def java_property_escape(value):
    # java.util.Properties syntax treats backslashes and leading spaces specially.
    value = str(value).replace('\\', '\\\\').replace('\n', '\\n').replace('\r', '\\r').replace('\t', '\\t')
    value = re.sub(r'([=:#!])', r'\\\1', value)
    if value.startswith(' '): value = '\\' + value
    return value
props.write_text('\n'.join([
  'storeFile=' + java_property_escape(ks_rel),
  'storePassword=' + java_property_escape(os.environ.get('BUBBLEWRAP_KEYSTORE_PASSWORD','')),
  'keyAlias=' + java_property_escape(os.environ.get('WB_KEY_ALIAS','')),
  'keyPassword=' + java_property_escape(os.environ.get('BUBBLEWRAP_KEY_PASSWORD','')),
]) + '\n', encoding='utf-8')

g = gradle.read_text(encoding='utf-8')
if 'wybuild-signing.properties' not in g and KTS:
    signing = '''
// Added by WyBuild: release builds use the same stable upload key for app updates.
val wybuildSigningFile = rootProject.file("wybuild-signing.properties")
val wybuildSigning = Properties()
if (wybuildSigningFile.exists()) { wybuildSigningFile.inputStream().use { wybuildSigning.load(it) } }
android {
    signingConfigs {
        maybeCreate("release").apply {
            if (wybuildSigningFile.exists()) {
                storeFile = rootProject.file(wybuildSigning.getProperty("storeFile"))
                storePassword = wybuildSigning.getProperty("storePassword")
                keyAlias = wybuildSigning.getProperty("keyAlias")
                keyPassword = wybuildSigning.getProperty("keyPassword")
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
                enableV4Signing = false
            }
        }
    }
    buildTypes {
        getByName("release") { signingConfig = signingConfigs.getByName("release") }
    }
}
'''
    gradle.write_text('import java.util.Properties\n' + g + signing, encoding='utf-8')
elif 'wybuild-signing.properties' not in g:
    signing = '''\n// Added by WyBuild: release builds use the same stable upload key for app updates.\ndef wybuildSigningFile = rootProject.file("wybuild-signing.properties")\ndef wybuildSigning = new java.util.Properties()\nif (wybuildSigningFile.exists()) { wybuildSigning.load(new FileInputStream(wybuildSigningFile)) }\nandroid {\n    signingConfigs {\n        release {\n            if (wybuildSigningFile.exists()) {\n                storeFile rootProject.file(wybuildSigning['storeFile'])\n                storePassword wybuildSigning['storePassword']\n                keyAlias wybuildSigning['keyAlias']\n                keyPassword wybuildSigning['keyPassword']\n                enableV1Signing = true\n                enableV2Signing = true\n                enableV3Signing = true\n                enableV4Signing = false\n            }\n        }\n    }\n    buildTypes {\n        release { signingConfig signingConfigs.release }\n    }\n}\n'''
    # Keep imports at the top; Groovy allows imports before statements only.
    g += signing
    gradle.write_text(g, encoding='utf-8')

# If Firebase Android config is present, wire Google's Gradle plugin so native Google sign-in and FCM can work.
workspace = Path(os.environ.get('GITHUB_WORKSPACE',''))
# Firebase client config may live at the repo root, under config/android (WyCut layout), in android/app, or arrive as a base64 variable.
source_google = workspace / 'google-services.json'
for candidate in ('google-services.json', 'config/android/google-services.json', 'android/app/google-services.json', 'app/google-services.json'):
    if (workspace / candidate).exists():
        source_google = workspace / candidate
        break
else:
    b64 = os.environ.get('GOOGLE_SERVICES_JSON_BASE64', '').strip()
    if b64:
        import base64
        source_google = workspace / '.wybuild-out' / 'google-services.json'
        source_google.parent.mkdir(parents=True, exist_ok=True)
        source_google.write_bytes(base64.b64decode(b64))
# Deep links: open the site's https links inside the app (Android App Links). Without this intent filter the
# "deeplinks" feature was selected but links still opened in the browser.
if 'deeplinks' in (config.get('nativeFeatures') or []) and manifest.exists():
    from urllib.parse import urlparse
    _host = (urlparse(str(config.get('webUrl') or '')).hostname or '').lower()
    _mtxt = manifest.read_text(encoding='utf-8')
    _act = re.search(r'<activity\b(?=[^>]*android:name="[^"]*MainActivity")[^>]*>', _mtxt)
    if not _host:
        print('::warning::Deep links were selected but no website URL was available, so no link filter was added.')
    elif not _act:
        raise SystemExit('Deep links were selected but MainActivity was not found in AndroidManifest.xml.')
    elif f'android:host="{_host}"' not in _mtxt:
        _hosts = [_host] + ([] if _host.startswith('www.') else ['www.' + _host])
        _data = '\n'.join(f'            <data android:scheme="https" android:host="{h}" />' for h in _hosts)
        _filter = f'''
        <intent-filter android:autoVerify="true">
            <action android:name="android.intent.action.VIEW" />
            <category android:name="android.intent.category.DEFAULT" />
            <category android:name="android.intent.category.BROWSABLE" />
{_data}
        </intent-filter>
'''
        manifest.write_text(_mtxt[:_act.end()] + _filter + _mtxt[_act.end():], encoding='utf-8')
        print(f'Deep links enabled for https://{_host}')

# Custom-scheme return path for OAuth/billing Custom Tab handoffs. PKCE is mandatory.
if manifest.exists():
    package_id = str(config.get('packageId') or '').lower()
    default_scheme = 'wybuild' if package_id in ('app.wybuildblack.vercel', 'app.wybuildapk.vercel', 'app.wybuild.vercel') else package_id.replace('.', '-')
    scheme = str(config.get('returnScheme') or default_scheme).lower()
    blocked = {'http','https','javascript','data','file','content','intent','about','chrome','android','ftp','mailto','tel','sms','market','blob','capacitor'}
    if not re.fullmatch(r'[a-z][a-z0-9+.-]{1,30}', scheme) or scheme in blocked:
        raise SystemExit('Invalid or blocked custom return scheme.')
    _mtxt = manifest.read_text(encoding='utf-8')
    _act = re.search(r'<activity\b(?=[^>]*android:name="[^"]*MainActivity")[^>]*>', _mtxt)
    if not _act:
        raise SystemExit('MainActivity was not found; cannot add the custom-scheme return path.')
    if f'android:scheme="{scheme}"' not in _mtxt:
        _filter = (f'\n        <intent-filter>\n            <action android:name="android.intent.action.VIEW" />\n'
                   f'            <category android:name="android.intent.category.DEFAULT" />\n'
                   f'            <category android:name="android.intent.category.BROWSABLE" />\n'
                   f'            <data android:scheme="{scheme}" />\n        </intent-filter>\n')
        manifest.write_text(_mtxt[:_act.end()] + _filter + _mtxt[_act.end():], encoding='utf-8')
        print(f'Custom-scheme return path enabled: {scheme}://')

# Incoming Android share target: declare Android SEND intents when enabled.


if 'sharetarget' in (config.get('nativeFeatures') or []) and manifest.exists():
    manifest_text = manifest.read_text(encoding='utf-8')
    activity_match = re.search(r'<activity\b(?=[^>]*android:name="[^"]*MainActivity")[^>]*>', manifest_text)
    if activity_match and 'android.intent.action.SEND' not in manifest_text:
        filters = '''
        <intent-filter>
            <action android:name="android.intent.action.SEND" />
            <category android:name="android.intent.category.DEFAULT" />
            <data android:mimeType="text/plain" />
        </intent-filter>
        <intent-filter>
            <action android:name="android.intent.action.SEND" />
            <category android:name="android.intent.category.DEFAULT" />
            <data android:mimeType="text/*" />
        </intent-filter>
        <intent-filter>
            <action android:name="android.intent.action.SEND" />
            <category android:name="android.intent.category.DEFAULT" />
            <data android:mimeType="image/*" />
        </intent-filter>
        <intent-filter>
            <action android:name="android.intent.action.SEND" />
            <category android:name="android.intent.category.DEFAULT" />
            <data android:mimeType="application/pdf" />
        </intent-filter>
        <intent-filter>
            <action android:name="android.intent.action.SEND_MULTIPLE" />
            <category android:name="android.intent.category.DEFAULT" />
            <data android:mimeType="image/*" />
        </intent-filter>
'''
        manifest_text = manifest_text[:activity_match.end()] + filters + manifest_text[activity_match.end():]
        manifest.write_text(manifest_text, encoding='utf-8')

    # Capacitor plugin exposes incoming share intent extras to the website.
    java_root = project / 'app/src/main/java'
    plugin_dir = java_root / 'com/wybuild/sharetarget'
    plugin_dir.mkdir(parents=True, exist_ok=True)
    plugin_java = plugin_dir / 'WyBuildShareTargetPlugin.java'
    plugin_java.write_text('''package com.wybuild.sharetarget;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "WyBuildShareTarget")
public class WyBuildShareTargetPlugin extends Plugin {
  private static final long MAX_FILE_BYTES = 50L * 1024 * 1024;

  // The activity is singleTask: a share that arrives while the app is open comes through onNewIntent, and
  // getIntent() would keep returning the intent the app was first started with.
  @Override
  protected void handleOnNewIntent(Intent intent) {
    super.handleOnNewIntent(intent);
    if (intent != null && getActivity() != null) getActivity().setIntent(intent);
  }

  @PluginMethod public void getSharedContent(PluginCall call) {
    final Activity activity = getActivity();
    final Intent intent = activity == null ? null : activity.getIntent();
    final JSObject result = new JSObject();
    String action = intent == null || intent.getAction() == null ? "" : intent.getAction();
    result.put("action", action);
    if (intent == null || !(Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action))) {
      result.put("mimeType", "");
      result.put("uris", new JSArray());
      result.put("files", new JSArray());
      call.resolve(result);
      return;
    }
    result.put("mimeType", intent.getType() == null ? "" : intent.getType());
    String text = intent.getStringExtra(Intent.EXTRA_TEXT);
    if (text != null) result.put("text", text);
    String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
    if (subject != null) result.put("subject", subject);
    final List<Uri> streams = new ArrayList<>();
    Uri single = intent.getParcelableExtra(Intent.EXTRA_STREAM);
    if (single != null) streams.add(single);
    ClipData clip = intent.getClipData();
    if (clip != null) {
      for (int i = 0; i < clip.getItemCount() && streams.size() < 10; i++) {
        Uri uri = clip.getItemAt(i).getUri();
        if (uri != null && !streams.contains(uri)) streams.add(uri);
      }
    }
    JSArray uris = new JSArray();
    for (Uri u : streams) uris.put(u.toString());
    result.put("uris", uris);
    // Consume this share so resuming the app does not deliver the same content again.
    activity.setIntent(new Intent(Intent.ACTION_MAIN));
    // content:// URIs cannot be loaded by the WebView and lose their access grant later, so copy each shared
    // file into the app cache and hand the page that path.
    getBridge().execute(() -> {
      JSArray files = new JSArray();
      for (Uri u : streams) {
        try { files.put(copyToCache(u)); } catch (Exception ignored) { /* skip an unreadable item */ }
      }
      result.put("files", files);
      call.resolve(result);
    });
  }

  private JSObject copyToCache(Uri uri) throws Exception {
    String name = "shared";
    try (Cursor c = getContext().getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
      if (c != null && c.moveToFirst() && c.getString(0) != null) name = c.getString(0);
    } catch (Exception ignored) { /* keep the default name */ }
    name = name.replaceAll("[^A-Za-z0-9._-]", "_");
    if (name.length() > 100) name = name.substring(name.length() - 100);
    File dir = new File(getContext().getCacheDir(), "wybuild-shared");
    if (!dir.isDirectory() && !dir.mkdirs()) throw new java.io.IOException("cache unavailable");
    File[] old = dir.listFiles();
    if (old != null) {
      long cutoff = System.currentTimeMillis() - 24L * 3600 * 1000;
      for (File f : old) if (f.lastModified() < cutoff) f.delete();
    }
    File out = new File(dir, System.nanoTime() + "-" + name);
    long total = 0;
    try (InputStream in = getContext().getContentResolver().openInputStream(uri); OutputStream os = new FileOutputStream(out)) {
      if (in == null) throw new java.io.IOException("unreadable");
      byte[] buffer = new byte[65536];
      for (int n; (n = in.read(buffer)) > 0; ) {
        total += n;
        if (total > MAX_FILE_BYTES) throw new java.io.IOException("too large");
        os.write(buffer, 0, n);
      }
    } catch (Exception e) {
      out.delete();
      throw e;
    }
    JSObject file = new JSObject();
    file.put("path", Uri.fromFile(out).toString());
    file.put("name", name);
    file.put("mimeType", getContext().getContentResolver().getType(uri));
    file.put("size", out.length());
    return file;
  }
}
''', encoding='utf-8')
    for main_activity in sorted([*java_root.rglob('MainActivity.java'), *java_root.rglob('MainActivity.kt')]):
        source = main_activity.read_text(encoding='utf-8')
        import_line = 'import com.wybuild.sharetarget.WyBuildShareTargetPlugin;'
        if import_line not in source:
            source = source.replace('import com.getcapacitor.BridgeActivity;', 'import com.getcapacitor.BridgeActivity;\n' + import_line)
        main_activity.write_text(source, encoding='utf-8')

# Feature-scoped runtime permission bridge for the permission catalogue. The site must call
# request() from the user action that needs the capability; no permission is requested at startup.
for main_activity in sorted([*java_root.rglob('MainActivity.java'), *java_root.rglob('MainActivity.kt')]):
    source = main_activity.read_text(encoding='utf-8')
    package_match = re.search(r'^package\s+([\w.]+)\s*;?', source, re.M)
    if not package_match: continue
    package_name = package_match.group(1)
    plugin_dir = java_root / Path(*package_name.split('.')) / 'wybuild'
    plugin_dir.mkdir(parents=True, exist_ok=True)
    plugin_file = plugin_dir / 'WyBuildPermissionsPlugin.java'
    plugin_source = r'''package __PACKAGE__.wybuild;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.provider.Settings;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(name = "WyBuildPermissions", permissions = {
  @Permission(alias = "camera", strings = { Manifest.permission.CAMERA }),
  @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }),
  @Permission(alias = "location", strings = { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION }),
  @Permission(alias = "locationCoarse", strings = { Manifest.permission.ACCESS_COARSE_LOCATION }),
  @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }),
  @Permission(alias = "bluetoothConnect", strings = { Manifest.permission.BLUETOOTH_CONNECT }),
  @Permission(alias = "bluetoothScan", strings = { Manifest.permission.BLUETOOTH_SCAN }),
  @Permission(alias = "contacts", strings = { Manifest.permission.READ_CONTACTS }),
  @Permission(alias = "calendar", strings = { Manifest.permission.READ_CALENDAR }),
  @Permission(alias = "mediaImages", strings = { Manifest.permission.READ_MEDIA_IMAGES }),
  @Permission(alias = "mediaVideo", strings = { Manifest.permission.READ_MEDIA_VIDEO }),
  @Permission(alias = "mediaAudio", strings = { Manifest.permission.READ_MEDIA_AUDIO })
})
public class WyBuildPermissionsPlugin extends Plugin {
  private String aliasFor(String feature) {
    switch (feature == null ? "" : feature.toLowerCase()) {
      case "camera": return "camera";
      case "microphone": case "record_audio": return "microphone";
      case "location": case "location_precise": return "location";
      case "location_approximate": return "locationCoarse";
      case "notifications": case "push": return "notifications";
      case "bluetooth": case "bluetooth_connect": return "bluetoothConnect";
      case "bluetooth_scan": return "bluetoothScan";
      case "contacts": return "contacts";
      case "calendar": return "calendar";
      case "media_images": return "mediaImages";
      case "media_video": return "mediaVideo";
      case "media_audio": return "mediaAudio";
      default: return null;
    }
  }
  private String permissionFor(String alias) {
    if ("camera".equals(alias)) return Manifest.permission.CAMERA;
    if ("microphone".equals(alias)) return Manifest.permission.RECORD_AUDIO;
    if ("location".equals(alias)) return Manifest.permission.ACCESS_FINE_LOCATION;
    if ("locationCoarse".equals(alias)) return Manifest.permission.ACCESS_COARSE_LOCATION;
    if ("notifications".equals(alias)) return Manifest.permission.POST_NOTIFICATIONS;
    if ("bluetoothConnect".equals(alias)) return Manifest.permission.BLUETOOTH_CONNECT;
    if ("bluetoothScan".equals(alias)) return Manifest.permission.BLUETOOTH_SCAN;
    if ("contacts".equals(alias)) return Manifest.permission.READ_CONTACTS;
    if ("calendar".equals(alias)) return Manifest.permission.READ_CALENDAR;
    if ("mediaImages".equals(alias)) return Manifest.permission.READ_MEDIA_IMAGES;
    if ("mediaVideo".equals(alias)) return Manifest.permission.READ_MEDIA_VIDEO;
    if ("mediaAudio".equals(alias)) return Manifest.permission.READ_MEDIA_AUDIO;
    return "";
  }
  // A permission that is not in the manifest is denied by Android without any prompt, which looks like a bug in the
  // page. Detect it and say what to change instead.
  private boolean isDeclared(String permission) {
    if (permission == null || permission.isEmpty()) return false;
    try {
      PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), PackageManager.GET_PERMISSIONS);
      if (info.requestedPermissions != null) for (String r : info.requestedPermissions) if (permission.equals(r)) return true;
    } catch (Exception ignored) { /* treated as not declared */ }
    return false;
  }
  private boolean isDeclaredFor(String alias) {
    if ("location".equals(alias)) return isDeclared(Manifest.permission.ACCESS_FINE_LOCATION) || isDeclared(Manifest.permission.ACCESS_COARSE_LOCATION);
    return isDeclared(permissionFor(alias));
  }
  private String rationale(String feature) {
    if ("camera".equals(feature)) return "Allow camera access only when you choose to capture a photo or video.";
    if ("microphone".equals(feature)) return "Allow microphone access only when you start recording or voice capture.";
    if (feature != null && feature.startsWith("location")) return "Allow location access only when you use a location feature.";
    if ("notifications".equals(feature) || "push".equals(feature)) return "Allow notifications so the app can show alerts you requested.";
    if (feature != null && feature.startsWith("bluetooth")) return "Allow nearby-device access only when you connect to or scan for a Bluetooth device.";
    if ("contacts".equals(feature)) return "Allow contact access only when you choose to use a contacts feature. Prefer the system contact picker when possible.";
    if ("calendar".equals(feature)) return "Allow calendar access only when the app needs to read your calendar.";
    return "Allow this permission only for the feature you just selected.";
  }
  private void resolveState(PluginCall call, String feature, String alias) {
    PermissionState state = getPermissionState(alias);
    String permission = permissionFor(alias);
    boolean rationale = !permission.isEmpty() && getActivity().shouldShowRequestPermissionRationale(permission);
    JSObject out = new JSObject(); out.put("feature", feature); out.put("granted", state == PermissionState.GRANTED);
    out.put("state", state.toString().toLowerCase()); out.put("shouldShowRationale", rationale);
    out.put("rationale", rationale(feature));
    out.put("declared", isDeclaredFor(alias));
    if ("location".equals(alias)) out.put("approximateGranted", getContext().checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED);
    call.resolve(out);
  }
  @PluginMethod public void check(PluginCall call) {
    String feature = call.getString("feature", ""); String alias = aliasFor(feature);
    if (alias == null) { call.reject("Unsupported or install-time permission feature: " + feature, "UNSUPPORTED_PERMISSION"); return; }
    if (("notifications".equals(alias) && Build.VERSION.SDK_INT < 33) || (("bluetoothConnect".equals(alias) || "bluetoothScan".equals(alias)) && Build.VERSION.SDK_INT < 31) || ((alias.startsWith("media")) && Build.VERSION.SDK_INT < 33)) {
      JSObject out = new JSObject(); out.put("feature", feature); out.put("granted", true); out.put("state", "granted"); out.put("shouldShowRationale", false); out.put("rationale", rationale(feature)); call.resolve(out); return;
    }
    resolveState(call, feature, alias);
  }
  @PluginMethod public void request(PluginCall call) {
    String feature = call.getString("feature", ""); String alias = aliasFor(feature);
    if (alias == null) { call.reject("Unsupported or install-time permission feature: " + feature, "UNSUPPORTED_PERMISSION"); return; }
    if (("notifications".equals(alias) && Build.VERSION.SDK_INT < 33) || (("bluetoothConnect".equals(alias) || "bluetoothScan".equals(alias)) && Build.VERSION.SDK_INT < 31) || ((alias.startsWith("media")) && Build.VERSION.SDK_INT < 33)) {
      JSObject out = new JSObject(); out.put("feature", feature); out.put("granted", true); out.put("state", "granted"); out.put("shouldShowRationale", false); out.put("rationale", rationale(feature)); call.resolve(out); return;
    }
    if (!isDeclaredFor(alias)) { call.reject("This build does not declare the Android permission for \"" + feature + "\". Turn it on under Android permissions in WyBuild and rebuild.", "PERMISSION_NOT_DECLARED"); return; }
    requestPermissionForAlias(alias, call, "permissionResult");
  }
  @PermissionCallback private void permissionResult(PluginCall call) {
    String feature = call.getString("feature", ""); String alias = aliasFor(feature);
    if (alias == null) { call.reject("Permission feature was lost during the request", "PERMISSION_CALLBACK_ERROR"); return; }
    resolveState(call, feature, alias);
  }
  @PluginMethod public void openSettings(PluginCall call) {
    try {
      Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); getContext().startActivity(intent); call.resolve();
    } catch (Exception e) { call.reject("Could not open Android app settings", "OPEN_SETTINGS_FAILED", e); }
  }
}
'''.replace('__PACKAGE__', package_name)
    plugin_file.write_text(plugin_source, encoding='utf-8')

# A committed lint baseline / lint.xml is honoured even if the Gradle file does not reference it yet.
if config.get('qualityGates') is not False:
    _g = gradle.read_text(encoding='utf-8')
    _lint = []
    if (project / 'app/lint-baseline.xml').is_file() and not re.search(r'\bbaseline\b', _g):
        _lint.append('baseline = file("lint-baseline.xml")')
    if (project / 'app/lint.xml').is_file() and 'lintConfig' not in _g:
        _lint.append('lintConfig = file("lint.xml")')
    if _lint and '// WyBuild lint' not in _g:
        gradle.write_text(_g + '\n// WyBuild lint\nandroid {\n    lint {\n        ' + '\n        '.join(_lint + ['abortOnError = true']) + '\n    }\n}\n', encoding='utf-8')
        print('::notice::WyBuild patch: wired committed Android Lint baseline/config.')

# Android Photo Picker: one-off photo/video selection without any READ_MEDIA_* permission.
for main_activity in sorted([*java_root.rglob('MainActivity.java'), *java_root.rglob('MainActivity.kt')]):
    package_match = re.search(r'^package\s+([\w.]+)\s*;?', main_activity.read_text(encoding='utf-8'), re.M)
    if not package_match: continue
    package_name = package_match.group(1)
    plugin_dir = java_root / Path(*package_name.split('.')) / 'wybuild'
    plugin_dir.mkdir(parents=True, exist_ok=True)
    (plugin_dir / 'WyBuildMediaPlugin.java').write_text(r'''package __PACKAGE__.wybuild;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "WyBuildMedia")
public class WyBuildMediaPlugin extends Plugin {
  @PluginMethod public void pick(PluginCall call) {
    String type = call.getString("type", "image");
    boolean multiple = Boolean.TRUE.equals(call.getBoolean("multiple", false));
    String mime = "video".equals(type) ? "video/*" : "all".equals(type) ? "*/*" : "image/*";
    Intent intent;
    if (Build.VERSION.SDK_INT >= 33) {
      intent = new Intent(MediaStore.ACTION_PICK_IMAGES);
      if (!"all".equals(type)) intent.setType(mime);
      if (multiple) intent.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, Math.min(10, MediaStore.getPickImagesMaxLimit()));
    } else {
      intent = new Intent(Intent.ACTION_GET_CONTENT);
      intent.addCategory(Intent.CATEGORY_OPENABLE);
      intent.setType(mime);
      if ("all".equals(type)) intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/*", "video/*"});
      intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
    }
    try { startActivityForResult(call, intent, "picked"); }
    catch (Exception e) { call.reject("No photo picker is available on this device", "PICKER_UNAVAILABLE", e); }
  }
  @ActivityCallback private void picked(PluginCall call, ActivityResult result) {
    if (call == null) return;
    Intent data = result.getData();
    final List<Uri> uris = new ArrayList<>();
    if (result.getResultCode() == Activity.RESULT_OK && data != null) {
      ClipData clip = data.getClipData();
      if (clip != null) for (int i = 0; i < clip.getItemCount() && i < 10; i++) uris.add(clip.getItemAt(i).getUri());
      else if (data.getData() != null) uris.add(data.getData());
    }
    getBridge().execute(() -> {
      try {
        JSArray files = new JSArray();
        for (Uri uri : uris) files.put(copyToCache(uri));
        JSObject out = new JSObject(); out.put("files", files); out.put("cancelled", uris.isEmpty()); call.resolve(out);
      } catch (Exception e) { call.reject("Could not read the selected media", "PICKER_READ_FAILED", e); }
    });
  }
  private JSObject copyToCache(Uri uri) throws Exception {
    String name = "media";
    try (Cursor c = getContext().getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
      if (c != null && c.moveToFirst() && c.getString(0) != null) name = c.getString(0);
    }
    name = name.replaceAll("[^A-Za-z0-9._-]", "_");
    if (name.length() > 100) name = name.substring(name.length() - 100);
    File dir = new File(getContext().getCacheDir(), "wybuild-picked");
    if (!dir.isDirectory() && !dir.mkdirs()) throw new java.io.IOException("cache unavailable");
    File[] stale = dir.listFiles();
    if (stale != null) {
      long cutoff = System.currentTimeMillis() - 24L * 3600 * 1000;
      for (File f : stale) if (f.lastModified() < cutoff) f.delete();
    }
    File out = new File(dir, System.nanoTime() + "-" + name);
    try (InputStream in = getContext().getContentResolver().openInputStream(uri); OutputStream os = new FileOutputStream(out)) {
      if (in == null) throw new java.io.IOException("unreadable");
      byte[] buffer = new byte[65536];
      for (int n; (n = in.read(buffer)) > 0; ) os.write(buffer, 0, n);
    }
    JSObject file = new JSObject();
    file.put("path", Uri.fromFile(out).toString()); file.put("name", name);
    file.put("mimeType", getContext().getContentResolver().getType(uri)); file.put("size", out.length());
    return file;
  }
}
'''.replace('__PACKAGE__', package_name), encoding='utf-8')

# Digital Asset Links for Capacitor App Links. Only a real release certificate is ever written.
if 'deeplinks' in (config.get('nativeFeatures') or []):
    from urllib.parse import urlparse
    import subprocess
    out_dir = Path(os.environ.get('GITHUB_WORKSPACE', '.')) / '.wybuild-out' / 'dist'
    play_fp = str(config.get('playSigningFingerprint') or '').replace(':', '').strip().upper()
    play_fp = ':'.join(play_fp[i:i+2] for i in range(0, 64, 2)) if re.fullmatch(r'[0-9A-F]{64}', play_fp) else ''
    if os.environ.get('SIGN_MODE') == 'remote':
        out_dir.mkdir(parents=True, exist_ok=True)
        if play_fp: (out_dir / 'play-signing-fingerprint.txt').write_text(play_fp + '\n', encoding='utf-8')
        print('::notice::assetlinks.json will be written by the signing service with the release certificate.')
    elif os.environ.get('USE_KEYSTORE') == 'false':
        print('::warning::assetlinks.json was not generated: a temporary test key is not a release certificate. Upload your release keystore and rebuild.')
    elif urlparse(str(config.get('webUrl') or '')).hostname:
        listing = subprocess.run(['keytool', '-list', '-v', '-keystore', str(ks), '-alias', os.environ.get('WB_KEY_ALIAS', ''), '-storepass:env', 'BUBBLEWRAP_KEYSTORE_PASSWORD'], capture_output=True, text=True).stdout
        fp = re.search(r'SHA-?256:\s*([0-9A-Fa-f:]{95})', listing)
        if not fp:
            raise SystemExit('Deep links need assetlinks.json, but the release certificate SHA-256 could not be read from the keystore.')
        prints = [fp.group(1).upper()] + ([play_fp] if play_fp and play_fp != fp.group(1).upper() else [])
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / 'assetlinks.json').write_text(json.dumps([{'relation': ['delegate_permission/common.handle_all_urls'], 'target': {'namespace': 'android_app', 'package_name': meta.get('packageId') or config.get('packageId'), 'sha256_cert_fingerprints': prints}}], indent=2) + '\n', encoding='utf-8')
        print('assetlinks.json generated; publish it at /.well-known/assetlinks.json on every linked host.')

# Register all generated custom plugins in one MainActivity.onCreate method. Keeping this
# in one place prevents duplicate onCreate methods when contacts and share-target are both enabled.
for main_activity in (project / 'app/src/main/java').rglob('MainActivity.java'):
    source = main_activity.read_text(encoding='utf-8')
    plugin_registrations = []
    downloads_plugin = main_activity.parent / 'wybuild' / 'WyBuildDownloadsPlugin.java'
    if downloads_plugin.exists():
        import_line = 'import ' + '.'.join(downloads_plugin.relative_to(project / 'app/src/main/java').with_suffix('').parts) + ';'
        if import_line not in source:
            source = source.replace('import com.getcapacitor.BridgeActivity;', 'import com.getcapacitor.BridgeActivity;\n' + import_line)
        plugin_registrations.append('        registerPlugin(WyBuildDownloadsPlugin.class);')
    contacts_plugin = main_activity.parent / 'wybuild' / 'WyBuildContactsPlugin.java'
    permissions_plugin = main_activity.parent / 'wybuild' / 'WyBuildPermissionsPlugin.java'
    share_plugin = project / 'app/src/main/java/com/wybuild/sharetarget/WyBuildShareTargetPlugin.java'
    if permissions_plugin.exists():
        import_line = 'import ' + '.'.join(permissions_plugin.relative_to(project / 'app/src/main/java').with_suffix('').parts) + ';'
        if import_line not in source:
            source = source.replace('import com.getcapacitor.BridgeActivity;', 'import com.getcapacitor.BridgeActivity;\n' + import_line)
        plugin_registrations.append('        registerPlugin(WyBuildPermissionsPlugin.class);')
    media_plugin = main_activity.parent / 'wybuild' / 'WyBuildMediaPlugin.java'
    if media_plugin.exists():
        import_line = 'import ' + '.'.join(media_plugin.relative_to(project / 'app/src/main/java').with_suffix('').parts) + ';'
        if import_line not in source:
            source = source.replace('import com.getcapacitor.BridgeActivity;', 'import com.getcapacitor.BridgeActivity;\n' + import_line)
        plugin_registrations.append('        registerPlugin(WyBuildMediaPlugin.class);')
    if contacts_plugin.exists():
        import_line = 'import ' + '.'.join(contacts_plugin.relative_to(project / 'app/src/main/java').with_suffix('').parts) + ';'
        if import_line not in source:
            source = source.replace('import com.getcapacitor.BridgeActivity;', 'import com.getcapacitor.BridgeActivity;\n' + import_line)
        plugin_registrations.append('        registerPlugin(WyBuildContactsPlugin.class);')
    if share_plugin.exists():
        if 'import com.wybuild.sharetarget.WyBuildShareTargetPlugin;' not in source:
            source = source.replace('import com.getcapacitor.BridgeActivity;', 'import com.getcapacitor.BridgeActivity;\nimport com.wybuild.sharetarget.WyBuildShareTargetPlugin;')
        plugin_registrations.append('        registerPlugin(WyBuildShareTargetPlugin.class);')
    if plugin_registrations:
        # Find Bundle onCreate methods even when the project uses annotations, final parameters,
        # fully-qualified Bundle types or a throws clause. The old narrow regex missed these forms
        # and could append a second lifecycle override to a native MainActivity.
        declarations = list(re.finditer(r'\bvoid\s+onCreate\s*\(([^)]*)\)\s*(?:throws\s+[^\{]+)?\{', source))
        bundle_methods = [m for m in declarations if re.search(r'(?:^|[.\s])Bundle\s+\w+\s*$', m.group(1))]

        def method_end(text, opening):
            depth = 1
            i = opening
            in_string = None
            escaped = False
            while i < len(text):
                ch = text[i]
                if in_string:
                    if escaped: escaped = False
                    elif ch == '\\': escaped = True
                    elif ch == in_string: in_string = None
                elif ch in ('"', "'"): in_string = ch
                elif ch == '{': depth += 1
                elif ch == '}':
                    depth -= 1
                    if depth == 0: return i + 1
                i += 1
            raise SystemExit('MainActivity has an unterminated onCreate method; repair its Java braces before building.')

        if len(bundle_methods) > 1:
            # Older WyBuild runs could append a generated lifecycle override beside the app's own
            # onCreate. Preserve the app's custom method, move generated registrations into it,
            # and remove only methods whose complete body is WyBuild boilerplate.
            generated = []
            for m in bundle_methods:
                end = method_end(source, m.end())
                body = source[m.end():end-1]
                if re.fullmatch(r'[\s;]*(?:(?:registerPlugin\s*\([^;]+\)\s*;|super\.onCreate\s*\([^;]*\)\s*;|//[^\n]*|/\*[\s\S]*?\*/)[\s;]*)*', body):
                    regs = re.findall(r'registerPlugin\s*\([^;]+\)\s*;', body)
                    generated.append((m.start(), end, regs))
            if not generated:
                raise SystemExit(f'MainActivity contains {len(bundle_methods)} onCreate(Bundle) methods with custom logic. WyBuild will not delete application code; merge them into one method and rebuild.')
            # Prefer an application-owned method when one exists; otherwise keep the first generated method.
            generated_starts = {x[0] for x in generated}
            keep = next((m for m in bundle_methods if m.start() not in generated_starts), bundle_methods[0])
            merged_regs = []
            for _, _, regs in generated:
                for reg in regs:
                    if reg not in merged_regs: merged_regs.append(reg)
            remove_spans = [(a,b) for a,b,_ in generated if a != keep.start()]
            for a,b in reversed(remove_spans):
                source = source[:a] + source[b:]
            declarations = list(re.finditer(r'\bvoid\s+onCreate\s*\(([^)]*)\)\s*(?:throws\s+[^\{]+)?\{', source))
            bundle_methods = [m for m in declarations if re.search(r'(?:^|[.\s])Bundle\s+\w+\s*$', m.group(1))]
            keep = next((m for m in bundle_methods if m.start() not in {a for a,_ in remove_spans}), bundle_methods[0])
            keep_end = method_end(source, keep.end())
            keep_body = source[keep.end():keep_end-1]
            missing_regs = [r for r in merged_regs if r not in keep_body]
            if missing_regs:
                source = source[:keep.end()] + '\n        ' + '\n        '.join(missing_regs) + source[keep.end():]
            declarations = list(re.finditer(r'\bvoid\s+onCreate\s*\(([^)]*)\)\s*(?:throws\s+[^\{]+)?\{', source))
            bundle_methods = [m for m in declarations if re.search(r'(?:^|[.\s])Bundle\s+\w+\s*$', m.group(1))]
            if len(bundle_methods) != 1:
                raise SystemExit(f'WyBuild could not reduce MainActivity to one onCreate(Bundle) method (found {len(bundle_methods)}). Merge the lifecycle methods manually.')

        if bundle_methods:
            on_create = bundle_methods[0]
            body_start = on_create.end()
            missing = [r for r in plugin_registrations if r.strip() not in source[body_start:method_end(source, body_start)-1]]
            if missing:
                source = source[:body_start] + '\n' + '\n'.join(missing) + source[body_start:]
        elif declarations:
            raise SystemExit('MainActivity has an onCreate method whose parameter is not a supported Bundle signature. WyBuild will not create a duplicate lifecycle method; register WyBuild plugins in the existing method.')
        else:
            class_match = re.search(r'public class MainActivity extends BridgeActivity\s*\{', source)
            if class_match:
                block = '\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n' + '\n'.join(plugin_registrations) + '\n        super.onCreate(savedInstanceState);\n    }\n'
                if share_plugin.exists() and 'protected void onNewIntent(' not in source:
                    block += '    @Override\n    protected void onNewIntent(android.content.Intent intent) {\n        super.onNewIntent(intent);\n        setIntent(intent);\n    }\n'
                source = source[:class_match.end()] + block + source[class_match.end():]
            else:
                raise SystemExit('Could not safely locate public MainActivity extends BridgeActivity; register WyBuild plugins manually rather than generating a duplicate lifecycle override.')
    main_activity.write_text(source, encoding='utf-8')

# Kotlin MainActivity support for WyBuild-generated Java Capacitor plugins. Kotlin uses
# the same imports and plugin classes, but requires ::class.java registration syntax.
for main_activity in (project / 'app/src/main/java').rglob('MainActivity.kt'):
    source = main_activity.read_text(encoding='utf-8')
    package_match = re.search(r'^package\s+([\w.]+)\s*$', source, re.M)
    if not package_match:
        raise SystemExit(f'Could not determine the package for Kotlin MainActivity: {main_activity.relative_to(project)}')
    package_name = package_match.group(1)
    plugin_specs = [
        (main_activity.parent / 'wybuild' / 'WyBuildDownloadsPlugin.java', f'{package_name}.wybuild.WyBuildDownloadsPlugin'),
        (main_activity.parent / 'wybuild' / 'WyBuildContactsPlugin.java', f'{package_name}.wybuild.WyBuildContactsPlugin'),
        (main_activity.parent / 'wybuild' / 'WyBuildPermissionsPlugin.java', f'{package_name}.wybuild.WyBuildPermissionsPlugin'),
        (main_activity.parent / 'wybuild' / 'WyBuildMediaPlugin.java', f'{package_name}.wybuild.WyBuildMediaPlugin'),
        (project / 'app/src/main/java/com/wybuild/sharetarget/WyBuildShareTargetPlugin.java', 'com.wybuild.sharetarget.WyBuildShareTargetPlugin'),
    ]
    registrations = []
    for plugin_file, qualified_name in plugin_specs:
        if not plugin_file.exists():
            continue
        import_line = f'import {qualified_name}'
        if import_line not in source:
            bridge_import = re.search(r'(?m)^import\s+com\.getcapacitor\.BridgeActivity\s*$', source)
            if bridge_import:
                source = source[:bridge_import.end()] + '\n' + import_line + source[bridge_import.end():]
            else:
                package_line = re.search(r'(?m)^package\s+[\w.]+\s*;?$', source)
                if package_line:
                    source = source[:package_line.end()] + '\n\n' + import_line + source[package_line.end():]
        class_name = qualified_name.rsplit('.', 1)[-1]
        registrations.append(f'        registerPlugin({class_name}::class.java)')
    if registrations:
        on_create = re.search(r'override\s+fun\s+onCreate\s*\(\s*[A-Za-z_]\w*\s*:\s*(?:android\.os\.)?Bundle\?\s*\)\s*\{', source)
        if on_create:
            body_start = on_create.end()
            missing = [line for line in registrations if line.strip() not in source]
            if missing:
                source = source[:body_start] + '\n' + '\n'.join(missing) + source[body_start:]
        else:
            class_body = re.search(r'class\s+MainActivity\s*:\s*BridgeActivity\s*\(\s*\)\s*\{', source)
            class_decl = re.search(r'class\s+MainActivity\s*:\s*BridgeActivity\s*\(\s*\)', source)
            if re.search(r'override\s+fun\s+onCreate\s*\(', source):
                raise SystemExit('Kotlin MainActivity has a custom onCreate signature WyBuild cannot safely patch. Register WyBuild plugins there or use override fun onCreate(savedInstanceState: Bundle?).')
            block = '\n    override fun onCreate(savedInstanceState: Bundle?) {\n' + '\n'.join(registrations) + '\n        super.onCreate(savedInstanceState)\n    }\n'
            if class_body:
                source = source[:class_body.end()] + block + source[class_body.end():]
            elif class_decl:
                source = source[:class_decl.end()] + ' {' + block + '}\n' + source[class_decl.end():]
            else:
                raise SystemExit('Kotlin MainActivity was found but its BridgeActivity class declaration could not be safely patched; register WyBuild plugins manually.')
        main_activity.write_text(source, encoding='utf-8')
        print(f'Registered WyBuild-generated plugins in Kotlin {main_activity.relative_to(project)}')

# ---------------------------------------------------------------------------------------------------------------
# Projects that ship their own native (NDK/CMake) code, for example DFox's Oboe audio engine. The committed android/
# project is used as-is; this block only checks that the native build is really wired and fills small, safe gaps so a
# missing piece fails the build here instead of producing an APK that silently falls back to browser audio.
# ---------------------------------------------------------------------------------------------------------------
_main_dir = project / 'app/src/main'
_cmake_lists = sorted(_main_dir.rglob('CMakeLists.txt')) if _main_dir.exists() else []
_g = gradle.read_text(encoding='utf-8')
if _cmake_lists or 'externalNativeBuild' in _g:
    if 'externalNativeBuild' not in _g:
        raise SystemExit('Native sources (' + str(_cmake_lists[0].relative_to(project)) + ') are committed but app/build.gradle has no externalNativeBuild { cmake { path ... } }, so the native library would never be built and the app would silently use browser audio. Follow native/README-ANDROID-INSTALL.md step 2 (or run the installer) and commit the android/ folder.')
    _changed = False
    # Pin the NDK that the workflow installed, so Gradle never tries to download a different one mid-build.
    _ndk = os.environ.get('WB_NDK_VERSION', '').strip()
    if _ndk and not re.search(r'\bndkVersion\b', _g):
        _m = re.search(r'(?m)^android\s*\{', _g)
        if _m:
            _g = _g[:_m.end()] + f'\n    ndkVersion {"= " if KTS else ""}"{_ndk}"' + _g[_m.end():]; _changed = True
            print(f'Pinned ndkVersion {_ndk}')
    # Oboe is delivered as a prefab package; without prefab the CMake find_package(oboe) step fails.
    if re.search(r'com\.google\.oboe:oboe', _g) and not re.search(r'\bprefab\b', _g):
        _bf = re.search(r'(?m)^(\s*)buildFeatures\s*\{', _g)
        if _bf:
            _g = _g[:_bf.end()] + ('\n        prefab = true' if KTS else '\n        prefab true') + _g[_bf.end():]
        else:
            _m = re.search(r'(?m)^android\s*\{', _g)
            if not _m: raise SystemExit('Could not find the android { } block in app/build.gradle to enable prefab for Oboe.')
            _g = _g[:_m.end()] + ('\n    buildFeatures { prefab = true }' if KTS else '\n    buildFeatures { prefab true }') + _g[_m.end():]
        _changed = True
        print('Enabled buildFeatures.prefab for Oboe')
    if _changed:
        gradle.write_text(_g, encoding='utf-8')
    # A low-latency audio engine needs the microphone and audio routing permissions in the final manifest.
    if re.search(r'com\.google\.oboe:oboe', _g) and manifest.exists():
        add_permissions(manifest, ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS'])
    # Loopback-only cleartext (used by fast native stem upload) is permitted only through the committed network security config.
    _nsc = project / 'app/src/main/res/xml/network_security_config.xml'
    if _nsc.exists() and manifest.exists():
        _mt = manifest.read_text(encoding='utf-8')
        if 'networkSecurityConfig' not in _mt:
            _mt2 = re.sub(r'<application\b', '<application android:networkSecurityConfig="@xml/network_security_config"', _mt, count=1)
            if _mt2 != _mt:
                manifest.write_text(_mt2, encoding='utf-8')
                print('Added android:networkSecurityConfig for the loopback-only native stem upload.')
    # Tell the workflow which shared libraries must be inside the finished APK.
    _libs = []
    for _cm in _cmake_lists:
        _libs += re.findall(r'add_library\(\s*([A-Za-z0-9_.+-]+)\s+SHARED', _cm.read_text(encoding='utf-8', errors='replace'), flags=re.I)
    _meta_dir = Path(os.environ.get('GITHUB_WORKSPACE', '.')) / '.wybuild-out'
    _meta_dir.mkdir(parents=True, exist_ok=True)
    (_meta_dir / 'native-libs.txt').write_text('\n'.join(sorted(set(_libs))) + ('\n' if _libs else ''), encoding='utf-8')
    _uses_cpp_shared = any('c++_shared' in _cm.read_text(encoding='utf-8', errors='replace') for _cm in _cmake_lists)
    _uses_cpp_shared = _uses_cpp_shared or 'c++_shared' in _g
    (_meta_dir / 'uses-cpp-shared.txt').write_text('true' if _uses_cpp_shared else 'false', encoding='utf-8')
    print('Native code project detected; shared libraries required in the APK: ' + (', '.join(sorted(set(_libs))) or '(none declared)'))
    _app_id = re.search(r'applicationId\s*=?\s*["\']([^"\']+)["\']', _g)
    if _app_id and meta.get('packageId') and _app_id.group(1) != meta.get('packageId'):
        print(f"::warning::The committed android project uses applicationId {_app_id.group(1)} but WyBuild is configured for {meta.get('packageId')}. The APK keeps the committed applicationId; set the same package ID in WyBuild so Firebase and Play match.")

if any(f in (config.get('nativeFeatures') or []) for f in ('googleauth', 'push')) and not source_google.exists():
    raise SystemExit('Native Google/Apple sign-in or remote push was selected, but google-services.json is missing at the repository root. Add the Firebase Android config for the exact package ID and rebuild.')

if source_google.exists():
    # Fail early when Firebase config belongs to a different Android application ID.
    try:
        firebase_cfg = json.loads(source_google.read_text(encoding='utf-8'))
        firebase_packages = {c.get('client_info', {}).get('android_client_info', {}).get('package_name') for c in firebase_cfg.get('client', [])}
        if firebase_packages and meta.get('packageId') not in firebase_packages:
            raise SystemExit(f'google-services.json package name does not match WyBuild package ID {meta.get("packageId")}. Add the Firebase Android app for this exact package ID.')
    except json.JSONDecodeError as exc:
        raise SystemExit(f'google-services.json is not valid JSON: {exc}')
    shutil.copy2(source_google, project / 'app/google-services.json')
    # Native Google sign-in only works when the APK's signing SHA-1 is registered for this package in Firebase.
    try:
        import subprocess
        registered = {o.get('android_info', {}).get('certificate_hash', '').lower()
                      for c in firebase_cfg.get('client', [])
                      if c.get('client_info', {}).get('android_client_info', {}).get('package_name') == meta.get('packageId')
                      for o in c.get('oauth_client', []) if o.get('client_type') == 1 and o.get('android_info')}
        if os.environ.get('SIGN_MODE') == 'remote':
            print('::notice::Release signing is done by WyBuild after this build; make sure its SHA-1 is registered in Firebase for ' + str(meta.get('packageId')) + '.')
        elif os.environ.get('USE_KEYSTORE') == 'false':
            print('::notice::This is a temporary test key, so its SHA-1 was not validated against Firebase.')
        elif ks.exists():
            out = subprocess.run(['keytool', '-list', '-v', '-keystore', str(ks), '-alias', os.environ.get('WB_KEY_ALIAS', ''), '-storepass', os.environ.get('BUBBLEWRAP_KEYSTORE_PASSWORD', '')], capture_output=True, text=True).stdout
            m = re.search(r'SHA1:\s*([0-9A-Fa-f:]+)', out)
            sha1 = m.group(1).replace(':', '').lower() if m else ''
            if sha1 and sha1 not in registered:
                print(f'::warning::Native Google sign-in will fail with DEVELOPER_ERROR: this build is signed with SHA-1 {m.group(1)}, which is not registered for {meta.get("packageId")} in google-services.json. Add it in Firebase > Project settings > your Android app > Add fingerprint, download a fresh google-services.json, commit it, and rebuild.')
    except Exception as exc:  # diagnostics only
        print(f'::notice::Could not check the Firebase SHA-1 registration: {exc}')
    if root_gradle.exists():
        rg = root_gradle.read_text(encoding='utf-8')
        if 'com.google.gms.google-services' not in rg and 'com.google.gms:google-services' not in rg:
            # Prefer the modern plugins DSL when the template uses it. Otherwise add the
            # classpath inside the existing buildscript dependencies block (never append a
            # second, late buildscript block that can break Gradle's script ordering).
            plugins_match = re.search(r'(?m)^\s*plugins\s*\{', rg)
            if plugins_match:
                pos = plugins_match.end()
                line = 'id("com.google.gms.google-services") version "4.4.2" apply false' if root_gradle.name.endswith('.kts') else "id 'com.google.gms.google-services' version '4.4.2' apply false"
                rg = rg[:pos] + "\n    " + line + rg[pos:]
            else:
                dep_match = re.search(r'(?s)(buildscript\s*\{.*?dependencies\s*\{)', rg)
                if dep_match:
                    pos = dep_match.end()
                    rg = rg[:pos] + '\n        classpath("com.google.gms:google-services:4.4.2")' + rg[pos:]
                else:
                    rg = 'buildscript {\n    repositories {\n        google()\n        mavenCentral()\n    }\n    dependencies {\n        classpath("com.google.gms:google-services:4.4.2")\n    }\n}\n' + rg
            root_gradle.write_text(rg, encoding='utf-8')
    g = gradle.read_text(encoding='utf-8')
    if 'com.google.gms.google-services' not in g:
        g += '\napply(plugin = "com.google.gms.google-services")\n' if KTS else "\napply plugin: 'com.google.gms.google-services'\n"
        gradle.write_text(g, encoding='utf-8')
# Enable the Firebase Authentication plugin's Google provider. Without this the plugin's GoogleAuthProviderHandler is null and
# sign-in crashes with "Attempt to invoke virtual method ... GoogleAuthProviderHandler.signIn ... on a null object reference".
try:
    # 1) project variable that compiles the Google provider into the plugin
    var_gradle = project / 'variables.gradle'
    if var_gradle.exists():
        vg = var_gradle.read_text(encoding='utf-8')
        if 'rgcfaIncludeGoogle' not in vg:
            vg = re.sub(r'(ext\s*\{)', r'\1\n    rgcfaIncludeGoogle = true', vg, count=1)
            var_gradle.write_text(vg, encoding='utf-8')
    # 2) runtime plugin config inside the APK assets
    for cfg_path in (project / 'app/src/main/assets/capacitor.config.json', project / 'capacitor.config.json'):
        if cfg_path.exists():
            cj = json.loads(cfg_path.read_text(encoding='utf-8'))
            fa = cj.setdefault('plugins', {}).setdefault('FirebaseAuthentication', {})
            providers = set(fa.get('providers') or [])
            providers.add('google.com')
            fa['providers'] = sorted(providers)
            cfg_path.write_text(json.dumps(cj, indent=2), encoding='utf-8')
except Exception as exc:
    print(f'::warning::Could not enable the Google sign-in provider automatically: {exc}')

print('WyBuild Capacitor Android project finalized: release signing and requested permissions configured.')
