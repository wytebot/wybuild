#!/usr/bin/env bash
# Emulator smoke test for the release APK and/or the APKs bundletool derives from the AAB.
# GitHub-hosted emulator startup can briefly report "offline"; wait for Android boot before install.
set -euo pipefail
PACKAGE="$(node -p 'require("./.wybuild-out/capacitor-meta.json").packageId')"
SMOKE=.wybuild-out/smoke
mkdir -p "$SMOKE"
ADB="${ADB:-adb}"
ADB_WAIT_SECONDS="${WYBUILD_ADB_WAIT_SECONDS:-180}"
ADB_RETRIES="${WYBUILD_ADB_RETRIES:-4}"

adb_ready() {
  "$ADB" start-server >/dev/null 2>&1 || true
  local elapsed=0 state boot
  while [ "$elapsed" -lt "$ADB_WAIT_SECONDS" ]; do
    state="$("$ADB" get-state 2>/dev/null | tr -d '\r' || true)"
    if [ "$state" = "device" ]; then
      boot="$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)"
      if [ "$boot" = "1" ]; then
        # A final shell probe catches a device that dropped offline during boot.
        "$ADB" shell true >/dev/null 2>&1 && return 0
      fi
    fi
    sleep 3
    elapsed=$((elapsed + 3))
    if [ $((elapsed % 15)) -eq 0 ]; then
      "$ADB" start-server >/dev/null 2>&1 || true
    fi
  done
  echo "::error::Android emulator did not become ready within ${ADB_WAIT_SECONDS}s."
  "$ADB" devices -l || true
  return 1
}

adb_retry() {
  local attempt=1
  while [ "$attempt" -le "$ADB_RETRIES" ]; do
    if "$@"; then return 0; fi
    echo "::warning::ADB command failed (attempt ${attempt}/${ADB_RETRIES}); reconnecting to emulator."
    "$ADB" start-server >/dev/null 2>&1 || true
    adb_ready || true
    attempt=$((attempt + 1))
    sleep 2
  done
  echo "::error::ADB command failed after ${ADB_RETRIES} attempts: $*"
  "$ADB" devices -l || true
  return 1
}

adb_ready

launch_and_check() { # $1 = label
  adb_retry "$ADB" logcat -c
  adb_retry "$ADB" shell monkey -p "$PACKAGE" -c android.intent.category.LAUNCHER 1 >/dev/null
  sleep 25
  adb_retry "$ADB" logcat -d > "$SMOKE/logcat-$1.txt"
  PID="$(adb_retry "$ADB" shell pidof "$PACKAGE" | tr -d '\r' || true)"
  [ -n "$PID" ] || { echo "::error::[$1] The app process exited during the smoke test."; exit 1; }
  if grep -E "FATAL EXCEPTION|UnsatisfiedLinkError|Plugin not found" "$SMOKE/logcat-$1.txt"; then
    echo "::error::[$1] Fatal startup or native-plugin error. Inspect logcat-$1.txt."; exit 1
  fi
  adb_retry "$ADB" shell uiautomator dump /sdcard/wybuild-ui.xml >/dev/null 2>&1 && adb_retry "$ADB" pull /sdcard/wybuild-ui.xml "$SMOKE/ui-$1.xml" >/dev/null 2>&1 || true
  if [ -f "$SMOKE/ui-$1.xml" ] && grep -q "WyBuild could not start" "$SMOKE/ui-$1.xml"; then
    echo "::error::[$1] The startup error overlay is on screen."; exit 1
  fi
  if [ -s .wybuild-out/native-libs.txt ]; then
    adb_retry "$ADB" shell cat "/proc/$PID/maps" > "$SMOKE/maps-$1.txt" 2>/dev/null || true
    while IFS= read -r LIB; do
      [ -n "$LIB" ] || continue
      grep -qF "lib$LIB.so" "$SMOKE/maps-$1.txt" || grep -E "nativeloader.*lib$LIB\.so.*: ok" "$SMOKE/logcat-$1.txt" >/dev/null \
        || { echo "::error::[$1] lib$LIB.so was not loaded by the running app."; exit 1; }
    done < .wybuild-out/native-libs.txt
  fi
  adb_retry "$ADB" shell screencap -p /sdcard/wybuild-smoke.png
  adb_retry "$ADB" pull /sdcard/wybuild-smoke.png "$SMOKE/screenshot-$1.png" >/dev/null
  echo "[$1] Emulator smoke test passed: process $PID stayed alive."
}

install_or_skip() { # command... ; an ABI mismatch means "not tested", never "passed"
  local attempt=1
  while [ "$attempt" -le "$ADB_RETRIES" ]; do
    if "$@" > "$SMOKE/install.txt" 2>&1; then return 0; fi
    cat "$SMOKE/install.txt"
    if grep -qE "NO_MATCHING_ABIS|No matching|INSTALL_FAILED_NO_MATCHING_ABIS" "$SMOKE/install.txt"; then
      echo "::warning::Smoke test NOT RUN: this build has no ABI the x86_64 emulator can run. Add x86_64 to ABI filters or test on a device."
      exit 0
    fi
    if grep -qiE "device offline|no devices/emulators found|cannot connect to daemon|adb.*offline|device not found" "$SMOKE/install.txt"; then
      echo "::warning::Emulator ADB connection was transiently unavailable; retrying installation."
      "$ADB" start-server >/dev/null 2>&1 || true
      adb_ready || true
      attempt=$((attempt + 1))
      sleep 2
      continue
    fi
    echo "::error::Install failed for a non-transient reason."; return 1
  done
  echo "::error::Install failed after ${ADB_RETRIES} ADB retries."
  "$ADB" devices -l || true
  return 1
}

TESTED=0
case "${OUTPUT:-both}" in apk|both)
  APK="$(find .wybuild-out/dist -maxdepth 1 -name '*.apk' ! -name '*-debug.apk' | head -1)"
  test -n "$APK" || { echo "::error::No release APK to smoke-test."; exit 1; }
  install_or_skip "$ADB" install -r "$APK"
  launch_and_check apk
  adb_retry "$ADB" uninstall "$PACKAGE" >/dev/null || true; TESTED=1 ;;
esac
case "${OUTPUT:-both}" in aab|both)
  test -f .wybuild-out/app.apks || { echo "::error::bundletool APK set is missing."; exit 1; }
  install_or_skip java -jar "$WB_BUNDLETOOL" install-apks --apks=.wybuild-out/app.apks --adb="$(command -v "$ADB")"
  launch_and_check aab; TESTED=1 ;;
esac
[ "$TESTED" = 1 ] || { echo "::error::Nothing was smoke-tested."; exit 1; }
