# Android quality gates

`android-quality-gates.py` writes `.wybuild-out/android-quality-report.json` and emits actionable GitHub annotations. Blocking failures include unsupported Gradle boundaries, Java/Kotlin bytecode target mismatch, invalid ELF files, missing declared CMake libraries, missing `libc++_shared.so`, missing 64-bit native ABI and 16 KB page-size violations for target SDK 35+.

The workflow also validates local Capacitor assets and `server.url`, verifies release signatures, runs available source and Gradle tests, and optionally boots an API 34 x86_64 emulator. The smoke test's logcat and screenshot are uploaded separately. Warnings are reserved for inconclusive or optional checks and include a fix.

A successful CI job proves only the checks that actually ran. It does not prove real-device audio latency, Bluetooth behavior, Firebase delivery, Play review or compatibility with every vendor Android build.

The APK pass also consumes `aapt` permission/badging/manifest output, rejects a debuggable release or general cleartext manifest flag, reports unmapped packaged permissions, and scans packaged assets for keystores, service-account credentials and private-key/secret-like values. It does not yet replace a full bundletool/AAB audit, duplicate-class analysis, SBOM/license review or network-host allowlist.
