# WyBuild Android Gradle parity (v55)

WyBuild uses the repository's committed `android/` directory as the native source of truth. A committed tree is never moved or regenerated. Capacitor sync runs in place only when the Capacitor Android settings file is present; otherwise the build stops with `ANDROID_NOT_CAPACITOR`.

## Build configuration

The Capacitor path uses JDK 21 and Gradle's setup action cache. Release APK and AAB are built from the same release variant. Optional debug APK output is controlled by `debugVariant`. R8 minification and resource shrinking are controlled by `minifyEnabled` and `shrinkResources`; generated keep rules retain Capacitor plugin reflection and JNI native methods. The finalizer records every generated patch in `.wybuild-out/applied-patches.txt`.

The UI exposes ABI selection (`arm64-v8a` by default, optional `armeabi-v7a` and `x86_64`). Existing committed ABI filters are retained; conflicts produce a warning and the committed Gradle filters win. The committed Gradle wrapper and AGP versions are inspected. The current boundary gate accepts AGP 8.7–8.13 and Gradle 8.9–8.14, with Kotlin Gradle plugin 1.9–2.2; unsupported versions fail with a Build Doctor signature. JDK/AGP combinations still require real-run validation on each project.

## Native code

CMake shared-library targets are collected from committed CMakeLists files. The APK inspector checks every packaged `.so`, including transitive third-party libraries, validates ELF headers and PT_LOAD alignment, verifies required libraries for configured ABIs, and checks `libc++_shared.so` when CMake/Gradle indicates `c++_shared`. For target SDK 35+, any native library below 16 KB alignment fails unless `allow16kPageSizeOverride` is explicitly enabled. The override only suppresses the build gate; it does not make an incompatible library Play-compliant.

Native debug symbols are requested from AGP (`debugSymbolLevel FULL`) and collected when emitted. `mapping.txt`, lint report, native symbols and the JSON quality report are included in build artifacts when available.

## CI gates

When `qualityGates` is enabled, WyBuild runs the repository's typecheck/lint script (or `tsc --noEmit`) and its test script when present, then runs `lintRelease` and `testReleaseUnitTest` when those Gradle tasks exist. The API 34 x86_64 emulator test is controlled by `emulatorSmokeTest`; it installs the release APK, launches the app, checks process survival and startup/native fatal markers, and saves logcat and a screenshot. Native-library load verification is performed against `/proc/<pid>/maps` when the project declares CMake shared libraries.

## Limits

The report is deterministic evidence, not a Play approval. Android Lint baselines, exact variant/flavor selection, AAB-only emulator installation, Play App Signing uploads, Play review and physical-device validation remain project-dependent. No signing key or Firebase credential is fabricated.
