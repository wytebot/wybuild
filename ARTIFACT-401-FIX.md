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
