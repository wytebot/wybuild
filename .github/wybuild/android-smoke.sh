#!/usr/bin/env bash
# Emulator smoke test for the release APK and/or the APKs bundletool derives from the AAB.
set -euo pipefail
PACKAGE="$(node -p 'require("./.wybuild-out/capacitor-meta.json").packageId')"
SMOKE=.wybuild-out/smoke
mkdir -p "$SMOKE"
adb root >/dev/null 2>&1 && adb wait-for-device || true

launch_and_check() { # $1 = label
  adb logcat -c || true
  adb shell monkey -p "$PACKAGE" -c android.intent.category.LAUNCHER 1 >/dev/null
  sleep 25
  adb logcat -d > "$SMOKE/logcat-$1.txt"
  PID="$(adb shell pidof "$PACKAGE" | tr -d '\r' || true)"
  [ -n "$PID" ] || { echo "::error::[$1] The app process exited during the smoke test."; exit 1; }
  if grep -E "FATAL EXCEPTION|UnsatisfiedLinkError|Plugin not found" "$SMOKE/logcat-$1.txt"; then
    echo "::error::[$1] Fatal startup or native-plugin error. Inspect logcat-$1.txt."; exit 1
  fi
  adb shell uiautomator dump /sdcard/wybuild-ui.xml >/dev/null 2>&1 && adb pull /sdcard/wybuild-ui.xml "$SMOKE/ui-$1.xml" >/dev/null 2>&1 || true
  if [ -f "$SMOKE/ui-$1.xml" ] && grep -q "WyBuild could not start" "$SMOKE/ui-$1.xml"; then
    echo "::error::[$1] The startup error overlay is on screen."; exit 1
  fi
  if [ -s .wybuild-out/native-libs.txt ]; then
    adb shell cat "/proc/$PID/maps" > "$SMOKE/maps-$1.txt" 2>/dev/null || true
    while IFS= read -r LIB; do
      [ -n "$LIB" ] || continue
      # Libraries loaded straight from the APK do not show by name in maps, so the loader log also counts.
      grep -qF "lib$LIB.so" "$SMOKE/maps-$1.txt" || grep -E "nativeloader.*lib$LIB\.so.*: ok" "$SMOKE/logcat-$1.txt" >/dev/null \
        || { echo "::error::[$1] lib$LIB.so was not loaded by the running app."; exit 1; }
    done < .wybuild-out/native-libs.txt
  fi
  adb shell screencap -p /sdcard/wybuild-smoke.png
  adb pull /sdcard/wybuild-smoke.png "$SMOKE/screenshot-$1.png" >/dev/null
  echo "[$1] Emulator smoke test passed: process $PID stayed alive."
}

install_or_skip() { # command... ; an ABI mismatch means "not tested", never "passed"
  if ! "$@" > "$SMOKE/install.txt" 2>&1; then
    cat "$SMOKE/install.txt"
    if grep -qE "NO_MATCHING_ABIS|No matching|ABI" "$SMOKE/install.txt"; then
      echo "::warning::Smoke test NOT RUN: this build has no ABI the x86_64 emulator can run. Add x86_64 to ABI filters or test on a device."
      exit 0
    fi
    echo "::error::Install failed on the emulator."; exit 1
  fi
}

TESTED=0
case "${OUTPUT:-both}" in apk|both)
  APK="$(find .wybuild-out/dist -maxdepth 1 -name '*.apk' ! -name '*-debug.apk' | head -1)"
  test -n "$APK" || { echo "::error::No release APK to smoke-test."; exit 1; }
  install_or_skip adb install -r "$APK"
  launch_and_check apk
  adb uninstall "$PACKAGE" >/dev/null; TESTED=1 ;;
esac
case "${OUTPUT:-both}" in aab|both)
  test -f .wybuild-out/app.apks || { echo "::error::bundletool APK set is missing."; exit 1; }
  install_or_skip java -jar "$WB_BUNDLETOOL" install-apks --apks=.wybuild-out/app.apks --adb="$(command -v adb)"
  launch_and_check aab; TESTED=1 ;;
esac
[ "$TESTED" = 1 ] || { echo "::error::Nothing was smoke-tested."; exit 1; }
