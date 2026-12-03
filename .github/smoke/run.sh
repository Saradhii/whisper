#!/usr/bin/env bash
# Runs inside android-emulator-runner once the emulator has booted.
set -euo pipefail
OUT=smoke-out
mkdir -p "$OUT"
APP=com.whisper.app

# Restart the emulator with guest-side rendering. The workflow boots it with
# -gpu swiftshader_indirect, and on the first run (2026-12-03) the emulator
# process died ~4 s after the app launched, with nothing in logcat: host-side
# GL falling over on the app's Skia rendering is the likely cause. The
# settings live here because the automation maintaining this cannot edit
# workflow files.
adb emu kill || true
for _ in $(seq 1 30); do adb devices | grep -q emulator || break; sleep 2; done
"$ANDROID_HOME/emulator/emulator" -avd test -no-window -gpu guest -memory 6144 \
  -no-snapshot -no-boot-anim -camera-back none -camera-front none \
  > "$OUT/emulator.txt" 2>&1 &
adb wait-for-device
for _ in $(seq 1 180); do
  [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break
  sleep 2
done
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
# A phone-shaped screen; the default AVD is 320x640.
adb shell wm size 1080x2400
adb shell wm density 420
adb shell input keyevent 82 || true

adb install -r whisper-smoke-x86_64.apk
adb shell pm grant "$APP" android.permission.RECORD_AUDIO
adb shell pm grant "$APP" android.permission.POST_NOTIFICATIONS || true
adb logcat -c
adb logcat -v time > "$OUT/logcat.txt" 2>&1 &

status=0
maestro test .github/smoke/chat.yaml --test-output-dir "$OUT/chat" || status=$?

# The reply's timing line ("1:04 PM · 12s · first word 3.1s"), for the summary.
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
adb pull /sdcard/ui.xml "$OUT/chat-ui.xml" >/dev/null 2>&1 || true
timing=$(grep -o 'text="[^"]*first word[^"]*"' "$OUT/chat-ui.xml" 2>/dev/null | head -1 || true)
{
  echo "### Emulator smoke test"
  echo "- First reply timing (x86_64 emulator, NOT a phone measurement): ${timing:-not found}"
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"

if [ "$status" -eq 0 ]; then
  maestro test .github/smoke/live.yaml --test-output-dir "$OUT/live" || status=$?
fi
exit "$status"
