# Capacitor builds with committed native code (DFox / Oboe flow), workflow v54

WyBuild's Capacitor engine supports repositories that commit their own `android/` project and NDK/CMake sources. The committed Android project remains the source of truth: WyBuild only applies its existing targeted signing, permission, and plugin patches, and does not regenerate the native project.

## What v54 adds

- Kotlin `MainActivity.kt` is supported for WyBuild-generated Java Capacitor plugins (downloads, contacts, and share-target). Plugin imports and `registerPlugin(...::class.java)` calls are added idempotently. A custom Kotlin `onCreate` signature that cannot be safely patched fails with an actionable message instead of creating a duplicate method.
- The APK gate inspects every packaged `.so`, including third-party libraries. For `targetSdkVersion >= 35`, any ELF `PT_LOAD` segment alignment below 16 KB fails the build unless `allow16kPageSizeOverride: true` is explicitly set in WyBuild's build config. The override emits a warning because Play may reject the artifact.
- The Android build-tools `aapt` and APK `targetSdkVersion` must be available for the page-size check; inability to inspect the APK fails the build rather than silently skipping compliance.

## Existing native project requirements

1. Commit `android/` and the native source tree (for example `android/app/src/main/cpp`).
2. Ensure `app/build.gradle` wires committed CMake sources through `externalNativeBuild { cmake { path ... } }`.
3. Pin `ndkVersion` and CMake when the project requires specific versions. Oboe uses prefab and must be available to Gradle as a prefab dependency.
4. Ensure each declared shared library is built and packaged for the intended ABI. WyBuild currently enforces the required DFox library in `arm64-v8a`.
5. If a custom `MainActivity` already owns `onCreate`, register WyBuild-generated plugins there when the signature cannot be safely patched.

## Migration

Repositories installed at workflow v53 or earlier must reinstall/update the WyBuild workflow so `.github/workflows/wybuild-twa.yml` and `.github/wybuild/capacitor-finalize.py` are refreshed to v54. The canonical templates live under `workflow/`; the API version and installed-file manifest remain authoritative. Existing signing flows and standalone `server.url` prohibition are unchanged.

## Verification limits

CI validates generated source, Gradle wiring, packaged native libraries, and ELF page alignment. It does not prove audio latency, Bluetooth routing, recording stability, or behaviour on a physical device. Test the release on arm64 hardware, including speaker/wired/Bluetooth routing, app backgrounding, and long recordings.
