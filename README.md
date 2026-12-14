# WyBuild native Android: complete project

This single archive holds both projects. Open each folder as its own project.

## native-template/  (the Android app source, Kotlin + Jetpack Compose, no WebView)
- Quality layer (copied into every generated app):
  - app/src/main/java/com/wybuild/template/WyBuildApp.kt: Application class, crash hook, analytics consent sync
  - app/src/main/java/com/wybuild/template/core/preferences/: DataStore preferences, theme mode
  - app/src/main/java/com/wybuild/template/core/telemetry/: crash reporter and analytics interfaces, consent gate
  - app/src/main/java/com/wybuild/template/core/ui/StateViews.kt: loading, empty and error states
  - app/src/main/java/com/wybuild/template/core/review/: review policy and prompter
  - app/src/main/java/com/wybuild/template/settings/: Settings screen and view model
  - app/src/test/java/com/wybuild/template/core/: unit tests for the quality layer
- Generator: tools/generate.py (writes a new app from a JSON spec; see tools/example-spec.json)
- CI: .github/workflows/native-android.yml (tests, lint, release APK and AAB, checks, emulator smoke test)
- Scripts: scripts/native-smoke.sh, scripts/android-quality-gates.py
- examples/field-notes-generated/: an app produced by the generator, with the quality layer included

Verify: `./gradlew :app:testReleaseUnitTest :app:lintRelease :app:assembleRelease :app:bundleRelease` (run by CI; needs JDK 21 and Android SDK 36).
Status: not yet compiled. The first CI run is the real test.

## wybuild/  (the WyBuild web app with the native build option)
- api/index.js: native/build route (behind WB_NATIVE_BUILDS_ENABLED=1), billing mirrors the TWA route, native kind in install and status
- workflow/wybuild-native.yml: native build workflow installed in user repositories (authorizes with WyBuild, pulls the template, generates the app, builds)
- src/components/native/NativeBuildPanel.tsx: native build form and install button
- src/components/twa/TwaView.tsx: Web → Android / Native toggle
- tests/: static tests (node --test tests/*.test.mjs), 129 tests

Template repository the workflow pulls from: wytebot/wybuild-native-template (must be public).
