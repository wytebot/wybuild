# Android quality gates

`android-quality-gates.py` writes `.wybuild-out/android-quality-report.json` and emits actionable GitHub annotations. Blocking failures include unsupported Gradle boundaries, Java/Kotlin bytecode target mismatch, invalid ELF files, missing declared CMake libraries, missing `libc++_shared.so`, missing 64-bit native ABI and 16 KB page-size violations for target SDK 35+.

The workflow also validates local Capacitor assets and `server.url`, verifies release signatures, runs available source and Gradle tests, and optionally boots an API 35 x86_64 emulator. The smoke test's logcat and screenshot are uploaded separately. Warnings are reserved for inconclusive or optional checks and include a fix.

A successful CI job proves only the checks that actually ran. It does not prove real-device audio latency, Bluetooth behavior, Firebase delivery, Play review or compatibility with every vendor Android build.

The APK pass also consumes `aapt` permission/badging/manifest output, rejects a debuggable release or general cleartext manifest flag, reports unmapped packaged permissions, and scans packaged assets for keystores, service-account credentials and private-key/secret-like values. App Bundles are checked with bundletool (see IMPLEMENTATION-STATUS-v57.md), and packaged DEX files are scanned for duplicate classes. This does not replace SBOM/license review or network-host allowlist.


## Google Play release baseline (WyBuild v57)

- APKs intended for new Google Play app submissions or updates must target Android 16 / API 36 or later (effective 31 August 2026). WyBuild installs the API 36 SDK/build-tools and blocks an APK below target API 36. The app project may need a compatible Android Gradle Plugin and compileSdk 36+.
- Every release APK must pass APK Signature Scheme v2 and v3 verification and 16 KB ZIP alignment (`zipalign -c -P 16 -v 4`). Existing ELF PT_LOAD alignment checks still apply to every packaged native `.so`.
- The signed APK is suitable for direct install/testing. For publishing a standard mobile app through Google Play, upload the signed Android App Bundle (`.aab`); Google Play generates device-specific APKs from it. A successful CI gate is not a Play review or policy approval.

## Native web-to-APK workflow (v4)

The Native Android option accepts an existing web repository. The workflow installs its Node dependencies, runs the configured web build command, requires a static `index.html` in the configured output directory, and copies the generated site into a locally bundled Android WebView application. It then runs Android Gradle `test` and `lint`, creates a release APK and AAB, and verifies their signatures. The shell uses AndroidX WebKit's asset loader with an HTTPS app-assets origin and SPA fallback. Server-dependent web apps must be statically exported or use TWA/hosted mode. This workflow does not convert web UI into Compose screens or make Kotlin source editing a user requirement.

A successful job proves only the web build, Gradle tasks, artifact creation and signature checks that actually ran. The current v4 web-to-APK workflow does not claim an emulator smoke test or app-specific native integration validation.
