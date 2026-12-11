# WyBuild v57 implementation status

## Implemented
- API 36 alignment (`capacitor-finalize.py`, also `--align-sdk` for store-ready Bubblewrap builds): literal or `variables.gradle` compileSdk/targetSdk, AGP below 8.9 raised to 8.9.1, older Gradle wrapper raised. Fails before writing anything if AGP is outside 8.x/≤8.13 or a checksum-pinned wrapper needs a bump. Edits happen in the CI checkout only; commit them yourself to keep them. Expressions it cannot resolve are warned about and caught by the artifact checks.
- Kotlin DSL app/root Gradle files for the finalizer's patches.
- Downloads plugin: no `java.io.File.mkdirs()` gate. Android 9 and older save to the app's own external folder (no storage permission).
- `assetlinks.json` for Capacitor deep links, release certificate plus optional Play fingerprint; never for temporary keys. With remote signing the signer writes it.
- bundletool 1.18.3 (SHA-256 pinned): validate, manifest/config dump, build-apks, download size, ABI, ELF alignment, duplicate DEX classes. 200 MB download limit is checked against the whole estimated download.
- API 35 x86_64 emulator smoke test of the release APK and the AAB-derived APKs. A build with no emulator-compatible ABI is reported as NOT RUN.
- Quality gates: size metrics and optional `sizeBudgetMb`, large-screen restriction and broad media warnings, committed lint baseline/`lint.xml` wiring.
- `WyBuildNative.media.pick({ type, multiple })` system photo picker (max 10 items; copies are kept in the app cache until Android clears it).
- Bubblewrap: explicit v2/v3 verification, 16 KB zipalign check, shared quality gates.
- Play Billing is passed through only for the TWA shell.

## Fixed along the way
- v2/v3 signature check accepted `false` results.
- Emulator script was multi-line, but the runner action executes each line in a separate shell.
- `.github` workflow had the app URL placeholder instead of the live URL.

## Not implemented
- No Capacitor Play Billing plugin, Play Integrity or App Check.
- The smoke test does not assert edge-to-edge insets, predictive back, intents, or 16 KB page loading (the emulator image uses 4 KB pages).
- Splash screen behaviour was not changed.
- `github/` (no dot) is an older extra copy and was not touched.

## Still manual
Real GitHub Actions Gradle run (Capacitor and Bubblewrap), physical Android 15/16 and tablet/foldable QA, Play App Signing registration, publishing assetlinks.json, Data safety, content rating, closed testing, Play review.
