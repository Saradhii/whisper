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
boot() { # name of the virtual device, MB of memory
  adb emu kill || true
  for _ in $(seq 1 30); do adb devices | grep -q emulator || break; sleep 2; done
  "$ANDROID_HOME/emulator/emulator" -avd "$1" -no-window -gpu guest -memory "$2" \
    -no-snapshot -no-boot-anim -camera-back none -camera-front none \
    > "$OUT/emulator-$1.txt" 2>&1 &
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

  # Ten in the morning there, whatever the hour here. "An alarm for 7 tomorrow
  # morning" is more than the 24 hours an alarm can be set ahead when it is
  # asked before 7, so the app rightly declines and the chat test fails.
  local ahead zone
  ahead=$(((10 - 10#$(date -u +%H) + 24) % 24))
  if [ "$ahead" -le 12 ]; then zone="Etc/GMT-$ahead"; else zone="Etc/GMT+$((24 - ahead))"; fi
  adb shell cmd alarm set-timezone "$zone" || true
  echo "The time on the device: $(adb shell date)"

  adb install -r whisper-smoke-x86_64.apk
  adb shell pm grant "$APP" android.permission.RECORD_AUDIO
  for p in POST_NOTIFICATIONS READ_CALENDAR WRITE_CALENDAR; do
    adb shell pm grant "$APP" "android.permission.$p" || true
  done
  # On the second run (2026-12-03) Android relaunched the activity ~15 s after
  # the first launch, while the install's package broadcasts were still being
  # delivered on a just-booted emulator. Let them land first.
  sleep 60
  # Root, to watch the app's private files (google_apis images allow it).
  adb root >/dev/null 2>&1 || true
  sleep 3
  adb wait-for-device
  adb logcat -c
  adb logcat -v time > "$OUT/logcat-$1.txt" 2>&1 &
  # 4 MB/s: slow enough to look at a download from all sides. 10.0.2.2 is this
  # machine, seen from the emulator. background.sh lifts the limit.
  pkill -f smoke/slow.py || true
  python3 .github/smoke/slow.py 8899 4000000 > "$OUT/slow-$1.txt" 2>&1 &
  adb shell settings put global http_proxy 10.0.2.2:8899
}
boot test 8192

shot() { adb exec-out screencap -p > "$OUT/$1.png" 2>/dev/null || true; }

status=0
maestro test .github/smoke/download.yaml --test-output-dir "$OUT/download" || status=$?
# How the download does while the app is not on screen, until it is complete.
background=0
if [ "$status" -eq 0 ]; then
  bash .github/smoke/background.sh "$OUT/background" || background=$?
  if [ "$background" -eq 2 ]; then status=1; fi
fi

# Let the app make the model active.
[ "$status" -eq 0 ] && sleep 5

if [ "$status" -eq 0 ]; then
  maestro test .github/smoke/chat.yaml --test-output-dir "$OUT/chat" 2>&1 | tee "$OUT/chat-steps.txt" || status=$?
fi
shot after-chat
# What was in front, for when the chat could not start.
adb shell dumpsys window | grep -E 'mCurrentFocus|mFocusedApp' || true
if [ "$status" -eq 0 ]; then
  maestro test .github/smoke/live.yaml --test-output-dir "$OUT/live" || status=$?
fi

adb shell "ls -la /data/data/$APP/files/models/ /data/data/$APP/cache/engine/" > "$OUT/files.txt" 2>&1 || true
adb shell dumpsys meminfo "$APP" > "$OUT/meminfo.txt" 2>&1 || true
# To make sense of the speed: without AVX the model runs several times slower.
adb shell "grep -m2 -E 'model name|flags' /proc/cpuinfo" > "$OUT/cpu.txt" 2>&1 || true
# The app logs what every load and turn cost (src/engine/trace.ts).
grep -a -o '\[engine\].*' "$OUT/logcat-test.txt" | sed "s/'$//" > "$OUT/engine.txt" || true
cat "$OUT/engine.txt"

# Android 13 has another way to download off screen (a foreground service).
# Only the download is tried there.
older=skipped
if [ "$status" -eq 0 ]; then
  older=failed
  df -h / | tail -1
  image="system-images;android-33;google_apis;x86_64"
  tools=$(ls -d "$ANDROID_HOME"/cmdline-tools/*/bin | tail -1)
  yes | "$tools/sdkmanager" --install "$image" > "$OUT/sdkmanager.txt" 2>&1 || true
  echo no | "$tools/avdmanager" create avd --force -n older -k "$image" || true
  echo "disk.dataPartition.size=10G" >> "$HOME/.android/avd/older.avd/config.ini"
  boot older 4096
  if maestro test .github/smoke/download.yaml --test-output-dir "$OUT/older/download" &&
    bash .github/smoke/background.sh "$OUT/older/background"; then older=passed; fi
fi
{
  echo "### Emulator smoke test"
  echo "- Using the app: $([ "$status" -eq 0 ] && echo passed || echo "failed ($status)")"
  echo "- Downloading off screen, Android 14: $([ "$background" -eq 0 ] && echo passed || echo failed)"
  echo "- Downloading off screen, Android 13: $older"
  echo "- Loads and turns, in order (x86_64 emulator on a CI machine, NOT a phone):"
  echo '```'
  cat "$OUT/engine.txt"
  echo '```'
} >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
[ "$status" -eq 0 ] && [ "$background" -eq 0 ] && [ "$older" = passed ]
