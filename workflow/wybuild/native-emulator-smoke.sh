#!/usr/bin/env bash
set -euo pipefail
APK="${1:?Signed APK path required}"
PACKAGE="${2:?package id required}"
APKS="${3:?Bundletool APK set required}"
BUNDLETOOL="${4:?bundletool jar required}"
REPORT=.wybuild-out/emulator-smoke
mkdir -p "$REPORT"
adb wait-for-device
for _ in $(seq 1 60); do
  [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ] && break
  sleep 2
done
[ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = "1" ] || { echo '::error::Emulator did not finish booting.'; exit 1; }

launch_and_check() {
  local label="$1"
  adb logcat -c
  adb shell monkey -p "$PACKAGE" -c android.intent.category.LAUNCHER 1 | tee "$REPORT/launch-$label.txt"
  sleep 20
  local pid
  pid="$(adb shell pidof "$PACKAGE" | tr -d '\r' || true)"
  [ -n "$pid" ] || { echo "::error::$label app process exited after launch."; exit 1; }
  adb logcat -d > "$REPORT/logcat-$label.txt"
  if grep -E 'FATAL EXCEPTION|Fatal signal|UnsatisfiedLinkError|NoClassDefFoundError' "$REPORT/logcat-$label.txt"; then
    echo "::error::Fatal crash or native linkage error found during $label smoke test."; exit 1
  fi
  adb shell screencap -p "/sdcard/wybuild-native-$label.png"
  adb pull "/sdcard/wybuild-native-$label.png" "$REPORT/screenshot-$label.png" >/dev/null
  printf 'package=%s\npid=%s\nstatus=passed\n' "$PACKAGE" "$pid" > "$REPORT/result-$label.txt"
  adb uninstall "$PACKAGE" >/dev/null || true
}

adb install -r "$APK" | tee "$REPORT/install-apk.txt"
launch_and_check apk
java -jar "$BUNDLETOOL" install-apks --apks="$APKS" | tee "$REPORT/install-aab-derived-apks.txt"
launch_and_check aab
printf 'status=passed\nchecks=release-apk,aab-derived-apk\n' > "$REPORT/result.txt"
echo 'Native Android APK and AAB-derived emulator smoke tests passed.'
