# WyBuild Android Gradle parity (v57)

WyBuild uses the repository's committed `android/` directory as the native source of truth. A committed tree is never moved or regenerated. Capacitor sync runs in place only when the Capacitor Android settings file is present; otherwise the build stops with `ANDROID_NOT_CAPACITOR`.

## Build configuration

The Capacitor path uses JDK 21 and Gradle's setup action cache. Release APK and AAB are built from the same release variant. APK output is signed and verified with APK Signature Scheme v2 and v3, and checked with 16 KB zipalign. For Google Play publishing, upload the signed AAB; the APK is for direct installation/testing and compatible distribution channels. Optional debug APK output is controlled by `debugVariant`. R8 minification and resource shrinking are controlled by `minifyEnabled` and `shrinkResources`; generated keep rules retain Capacitor plugin reflection and JNI native methods. The finalizer records every generated patch in `.wybuild-out/applied-patches.txt`.

The UI exposes ABI selection (`arm64-v8a` by default, optional `armeabi-v7a` and `x86_64`). Existing committed ABI filters are retained; conflicts produce a warning and the committed Gradle filters win. The committed Gradle wrapper and AGP versions are inspected. The current boundary gate accepts AGP 8.7–8.13 and Gradle 8.9–8.14 (API 36 requires AGP 8.9+ and Gradle 8.11.1+, which the finalizer raises when it safely can), with Kotlin Gradle plugin 1.9–2.2; unsupported versions fail with a Build Doctor signature. JDK/AGP combinations still require real-run validation on each project.

## Native code

CMake shared-library targets are collected from committed CMakeLists files. The APK inspector checks every packaged `.so`, including transitive third-party libraries, validates ELF headers and PT_LOAD alignment, verifies required libraries for configured ABIs, and checks `libc++_shared.so` when CMake/Gradle indicates `c++_shared`. For Play submission, APKs must target API 36+ (Android 16) and pass 16 KB ZIP-entry alignment plus ELF PT_LOAD alignment checks. Any native library below 16 KB alignment fails unless `allow16kPageSizeOverride` is explicitly enabled. The override only suppresses the build gate; it does not make an incompatible library Play-compliant.

Native debug symbols are requested from AGP (`debugSymbolLevel FULL`) and collected when emitted. `mapping.txt`, lint report, native symbols and the JSON quality report are included in build artifacts when available.

## CI gates

When `qualityGates` is enabled, WyBuild runs the repository's typecheck/lint script (or `tsc --noEmit`) and its test script when present, then runs `lintRelease` and `testReleaseUnitTest` when those Gradle tasks exist. The API 35 x86_64 emulator test is controlled by `emulatorSmokeTest`; it installs the release APK and/or AAB-derived APKs, launches the app, checks process survival and startup/native fatal markers, and saves logcat and a screenshot. Native-library load verification is performed against `/proc/<pid>/maps` when the project declares CMake shared libraries.

## Limits

The report is deterministic evidence, not a Play approval. From 31 August 2026, new Play apps and updates must target API 36 or higher; WyBuild blocks APK artifacts below this level. The project must still satisfy Play policy, Data safety, app-content declarations, signing continuity and review. Exact variant/flavor selection, Play App Signing uploads, Play review and physical-device validation remain project-dependent. No signing key or Firebase credential is fabricated.

## Native web-to-APK workflow (v4)

The separate Native Android option builds an existing static web repository, then bundles its production output into a generated Android WebView shell using AndroidX WebKit's secure asset loader. Users do not author Kotlin screens or rewrite their web application. The workflow uses Gradle, JDK 17, Android Gradle Plugin 8.10.1, Gradle 8.11.1 and Android API 36 to run Gradle tests/lint and produce signed APK/AAB artifacts. Server-dependent apps need static export or a hosted workflow such as TWA. This workflow currently does not claim emulator smoke testing or automatic conversion of web UI into native Compose UI. See `NATIVE-ANDROID-RELEASE-PIPELINE.md`.
