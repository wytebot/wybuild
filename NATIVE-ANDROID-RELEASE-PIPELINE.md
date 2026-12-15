# Native Android web-to-APK pipeline (workflow v4)

The Native Android option accepts an existing web repository (for example React, Vite, Vue, Angular, or a statically exported Next.js app). WyBuild installs dependencies, runs the configured web build command, locates the production `index.html`, and bundles the generated output into a generated Android application. Users do not write Kotlin or recreate their screens. Internally, the generated Android shell uses a WebView with AndroidX WebKit's HTTPS asset loader so the website is served from a local app-assets origin and extensionless SPA routes can fall back to `index.html`.

This is web-to-APK packaging, not source-to-Compose conversion. A server-dependent Next.js app, API server, or other backend cannot run locally just because its frontend is packaged; use a static export for offline/local packaging or TWA/hosted mode for a deployed web app. Browser APIs and remote services remain subject to Android WebView and origin/security behavior. The generated shell declares Internet plus only the permissions of the opt-in features selected for the build, and it does not include the Capacitor plugin integrations (those belong to the Capacitor engine).

## Required release signing setup

Native builds require a valid release keystore before quota reservation. WyBuild accepts a repo-owned release key or syncs its configured default key into encrypted GitHub Actions secrets. The key file and passwords are not committed to the repository or sent to the browser.

Configure these Vercel environment variables for WyBuild if you want WyBuild to manage the default release key:

- `WB_KEYSTORE_BASE64`
- `WB_KEYSTORE_PASSWORD`
- `WB_KEY_ALIAS`
- `WB_KEY_PASSWORD`

The same release key must be retained for future app updates. Production apps should use a dedicated owner-controlled key and keep an offline backup.

## Workflow

1. WyBuild validates the app name, package ID, version, minimum SDK, build command and relative output directory.
2. The API authorizes the user, validates release signing, reserves quota/concurrency and issues a one-time build ticket.
3. GitHub Actions checks out the selected web repository and installs dependencies using its detected npm, pnpm or Yarn lockfile.
4. The configured web build command runs. WyBuild requires `index.html` in the configured output directory (`dist`, `build` or `out` when set to `auto`).
5. The static site is copied into the generated Android app's assets. The app shell uses AndroidX WebKit's `WebViewAssetLoader`, JavaScript and DOM storage, with file access disabled.
6. Gradle runs tests and lint, then builds the release APK and AAB using JDK 17, AGP 8.10.1, Gradle 8.11.1 and Android API/build-tools 36.
7. The workflow verifies the APK and AAB signatures and records SHA-256 checksums.
8. Signed APK, signed AAB and diagnostic reports are uploaded as separate GitHub Actions artifacts.

## Supported inputs and limitations

- Supported: static web projects that can be built on Ubuntu and produce a self-contained folder containing `index.html` and its assets.
- `auto` output detection checks `dist`, `build` and `out`. Monorepos or custom builds should provide the exact relative output directory.
- Server-rendered Next.js routes, Express servers, server actions and API routes are not bundled as running servers. Export those routes to static output where possible, or choose TWA/hosted mode.
- A static frontend that depends on remote APIs still needs those APIs deployed and reachable. Requests to remote APIs must allow the packaged app-assets origin (`https://appassets.androidplatform.net`) through their CORS policy; relative API paths that assume the production website origin need an app-specific API base URL or a compatible backend configuration. The app is not automatically offline-capable just because its UI assets are bundled.
- This separate workflow (wybuild-native.yml) has its own eight-feature set: camera, microphone, files, notifications, location, share, haptics and biometrics. Each is opt-in; only the selected ones add their manifest permission and enable the matching `WyBuildNative` bridge method (and, for camera, microphone and files, the standard WebView capture/chooser hooks). It does not include the Capacitor plugin set; Firebase, push, Play Billing and the other Capacitor opt-ins belong to the Capacitor engine in `wybuild-twa.yml`. `navigator.geolocation` is not forwarded to Android in this shell; use `WyBuildNative.getLocation()`.
- Gradle test/lint and signature checks do not replace emulator/device testing, app-specific functional tests, Play review or physical-device validation. The current v4 workflow does not claim emulator smoke testing.
- The Android app still uses a WebView runtime to execute web code. It does not translate HTML/CSS/JavaScript into native Compose UI.

