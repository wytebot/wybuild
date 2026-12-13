# Artifact download: 401 was reported as "artifact gone"

Symptom: Download on the Builds page opened a raw JSON page:
`GitHub has no downloadable artifact <id> in <repo> (HTTP 401)` / `ARTIFACT_GONE`.

Cause: api/index.js treated ANY response without a redirect Location as "artifact expired".
HTTP 401 means GitHub rejected the saved login token (revoked/expired/replaced), not that the artifact is gone.
The client then fell back to navigating the whole app to the proxy URL, showing the raw JSON.

Fix:
- api/index.js: new artifactRedirectOrThrow() used by GET /api/github/artifact and loadArtifactZip.
  401 -> GITHUB_AUTH_EXPIRED (sign out, sign in again); 403 -> GITHUB_FORBIDDEN / rate limit;
  404/410 -> ARTIFACT_GONE; 5xx -> GITHUB_ERROR.
- BuildsView.tsx: shows the server's message + hint inline; only falls back to the proxy on a network TypeError.

## Native (APK) download hardening
- nativeFiles.ts: every download gets a short unique suffix (re-downloading the same artifact no longer collides in Downloads/WyBuild).
- nativeFiles.ts: fallback tries Documents then app Cache (+ share sheet), so it works without storage permission.
- nativeFiles.ts + BuildsView.tsx: DownloadManager progress is polled for ~25 s; a failure now shows a reason instead of "Download started".
- capacitor-finalize.py (plugin source, workflow/ and .github/ copies): downloads allowed on roaming so they never wait forever.
- BuildsView.tsx: browser/TWA link click no longer uses target=_blank (blocked after the awaited request).
Existing repos need "Update workflow" (capacitor-finalize.py changed) and the APK must be rebuilt.

## Native features and permissions audit
Bridge (capacitor-bridge.entry.js):
- native.notifications.schedule: the default id was Date.now() (13 digits) and overflowed Android's 32-bit notification id, so scheduling failed. Ids are now valid ints, and notification permission is requested before scheduling.
- fetch() with a URL object was never rewritten to the live API host in native builds (only strings and Requests were).
- files.write/read/list/delete: public Documents can be refused on newer Android; writes fall back to private app storage and reads look in both.
- New files.writeCache; navigator.share({files}) now opens the Android share sheet instead of silently saving to Downloads.
- Share target uses the registered plugin proxy and returns shared files as readable cache copies (files[].webPath).
- Scroll-quality MutationObserver no longer watches the whole document tree.
Generated Android plugins (capacitor-finalize.py):
- Permissions: request() on a permission missing from the manifest used to be denied silently; it now rejects with PERMISSION_NOT_DECLARED and says what to enable. check/request also report declared and approximateGranted (Android 12 "approximate only" location).
- Share target: shares that arrive while the app is already open were ignored (stale intent); the same share was re-delivered on every resume; shared content:// files could not be read by the page. All three fixed (handleOnNewIntent, intent consumed after read, files copied to cache).
- Photo picker: old picked copies are pruned; unreadable streams handled. Contacts picker: clean error if no contacts app.
- Manifest: legacy BLUETOOTH/BLUETOOTH_ADMIN (maxSdk 30) were skipped when BLUETOOTH_CONNECT/SCAN was already declared (substring match).
TWA (WyBuildActivity.java): downloads and saveFile pick a free file name on Android 9 and older (DownloadManager failed / files were overwritten).
Existing repos need "Update workflow"; rebuild the APKs.
