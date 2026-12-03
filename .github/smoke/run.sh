#!/usr/bin/env bash
# Runs inside android-emulator-runner once the emulator has booted.
set -euo pipefail
OUT=smoke-out
mkdir -p "$OUT"
APP=com.whisper.app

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
