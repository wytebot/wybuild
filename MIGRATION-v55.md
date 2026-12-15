# WyBuild v55 migration

Repositories must reinstall/update the WyBuild Android workflow from the WyBuild UI. v55 installs the new `android-quality-gates.py` helper, bumps the workflow version, and synchronizes the canonical workflow with `.github/` copies. Builds started from an older installed workflow will be rejected as outdated and can be repaired by selecting Update workflow / starting Build again.

Behavior changes: committed `android/` directories are no longer moved aside when Capacitor metadata is absent; the build fails with a repair instruction instead. Release builds now apply configured R8/ABI options, run available quality gates, inspect every packaged native shared object, and can optionally run an API 34 emulator test and emit a debug APK. The explicit 16 KB override is a temporary exception only and may still result in Play rejection.

Existing signing and remote-signing handoff remain unchanged. Do not upload signing secrets to source or commit `google-services.json` service-account credentials. Verify the first v55 build with a plain Capacitor project, then a committed native CMake project, and finally a physical Android device.
