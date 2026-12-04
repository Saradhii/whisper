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
# A busy emulator's own launcher can hit an ANR, and its "isn't responding"
# dialog covers the app (run 47278325887 failed on exactly that, before the
# app had done anything). Suppress ANR dialogs; the flows also tap "Wait".
adb shell settings put global hide_error_dialogs 1 || true
# A phone-shaped screen; the default AVD is 320x640.
adb shell wm size 1080x2400
adb shell wm density 420
adb shell input keyevent 82 || true

adb install -r whisper-smoke-x86_64.apk
adb shell pm grant "$APP" android.permission.RECORD_AUDIO
adb shell pm grant "$APP" android.permission.POST_NOTIFICATIONS || true
# On the second run (2026-12-03) Android relaunched the activity ~15 s after
# the first launch, while the install's package broadcasts were still being
# delivered on a just-booted emulator. Let them land first.
sleep 60
# Root, to watch the app's private files (google_apis images allow it).
adb root >/dev/null 2>&1 || true
sleep 3
adb wait-for-device
adb logcat -c
adb logcat -v time > "$OUT/logcat.txt" 2>&1 &

shot() { adb exec-out screencap -p > "$OUT/$1.png" 2>/dev/null || true; }

status=0
# A build with the model inside the APK (plugins/withBundledModel.js) has no
# download to drive: the app copies the model out on first launch, and
# chat.yaml's wait for the composer covers that copy, the model load and the
# one-time prefix prefill.
bundled=0
# Not `grep -q`: it exits at the first match, unzip dies of SIGPIPE, and under
# pipefail the pipeline then counts as FAILED (run 47339797224 took the
# download path on a bundled APK for exactly this).
if unzip -l whisper-smoke-x86_64.apk 2>/dev/null | grep 'assets/models/.*\.gguf' >/dev/null; then bundled=1; fi
if [ "$bundled" = 1 ]; then
  dl_result="none needed (model bundled in the APK)"; dl_secs=0
  echo "download result: $dl_result" | tee "$OUT/download.txt"
else
maestro test .github/smoke/download.yaml --test-output-dir "$OUT/download" || status=$?

# Wait for the model file, logging its size every 30 s. Fails fast if no
# bytes arrive for 5 minutes, instead of waiting out the whole budget.
MODEL=/data/data/$APP/files/models/llama-3.2-3b-q4km.gguf
# Prints nothing for a missing file. Never fails: under set -e -o pipefail a
# failing `part=$(size_of ...)` would end the script (third run, 2026-12-03).
size_of() { adb shell "stat -c %s $1 2>/dev/null" 2>/dev/null | tr -d '\r' || true; }
dl_start=$(date +%s); last=-1; last_change=$dl_start; dl_result=timeout
while [ "$status" -eq 0 ]; do
  now=$(date +%s)
  if [ -n "$(size_of "$MODEL")" ]; then dl_result=done; break; fi
  part=$(size_of "$MODEL.part"); part=${part:-0}
  echo "download t=$((now - dl_start))s part=$part" | tee -a "$OUT/download.txt"
  if [ "$part" != "$last" ]; then last=$part; last_change=$now; fi
  if [ $((now - last_change)) -ge 300 ]; then dl_result=stalled; break; fi
  if [ $((now - dl_start)) -ge 2400 ]; then break; fi
  [ $(( (now - dl_start) % 300 )) -lt 30 ] && shot "download-$((now - dl_start))s"
  sleep 30
done
dl_secs=$(( $(date +%s) - dl_start ))
echo "download result: $dl_result after ${dl_secs}s" | tee -a "$OUT/download.txt"
adb shell "ls -la /data/data/$APP/files/models/ /data/data/$APP/files/" > "$OUT/files.txt" 2>&1 || true
shot after-download
if [ "$status" -eq 0 ] && [ "$dl_result" != done ]; then status=1; fi
# Let the app persist "installed" and make the model active.
[ "$status" -eq 0 ] && sleep 15
fi

if [ "$status" -eq 0 ]; then
  # Every output line stamped with the wall clock, for the reply timings.
  maestro test .github/smoke/chat.yaml --test-output-dir "$OUT/chat" 2>&1 |
    while IFS= read -r line; do printf '%s %s\n' "$(date +%s.%N)" "$line"; done |
    tee "$OUT/chat-steps.txt" || status=$?
fi

# The reply's timing line ("1:04 PM · 12s · first word 3.1s"), for the summary.
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
adb pull /sdcard/ui.xml "$OUT/chat-ui.xml" >/dev/null 2>&1 || true
timing=$(grep -o 'text="[^"]*first word[^"]*"' "$OUT/chat-ui.xml" 2>/dev/null | sed 's/^text=//' | paste -sd ';' - || true)
# Send -> reply complete, measured identically on every app version. The clock
# starts when the text is in (the send tap follows at once; the tap's own
# COMPLETED line waits for the screen to settle and would start it late) and
# stops when "Stop generating" is gone.
replies=$(awk '/Input text/ && /COMPLETED/ {t0=$1}
  /"Stop generating" is not visible/ && /COMPLETED/ && t0 {printf "%s%.1fs", sep, $1-t0; sep="; "; t0=0}' \
  "$OUT/chat-steps.txt" 2>/dev/null || true)
echo "send -> reply complete: ${replies:-not measured}" | tee "$OUT/replies.txt"
# Launch -> composer usable. The first includes the one-time prefix prefill
# (minus whatever ran during the 15 s pause above); the second is a cold
# relaunch, which should only read the checkpoint back.
readies=$(awk '/Launch app/ && /COMPLETED/ {t0=$1}
  /"Ask anything…" is visible/ && /COMPLETED/ && t0 {printf "%s%.1fs", sep, $1-t0; sep="; "; t0=0}' \
  "$OUT/chat-steps.txt" 2>/dev/null || true)
echo "launch -> ready: ${readies:-not measured}" | tee -a "$OUT/replies.txt"
{
  echo "### Emulator smoke test"
  echo "- Model download: ${dl_result:-not reached} after ${dl_secs:-?}s"
  echo "- Send -> reply complete, \"Hi\", \"What up\", then battery after a cold relaunch (x86_64 emulator, NOT a phone measurement): ${replies:-not measured}"
  echo "- Launch -> ready (first load incl. one-time prefill; then cold relaunch): ${readies:-not measured}"
  echo "- The app's own timing lines, if this build has them: ${timing:-none}"
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"

if [ "$status" -eq 0 ]; then
  maestro test .github/smoke/live.yaml --test-output-dir "$OUT/live" || status=$?
fi
exit "$status"
