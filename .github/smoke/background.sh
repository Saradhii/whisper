#!/usr/bin/env bash
# The download while nobody is looking at the app, and its notification.
# Called by run.sh right after download.yaml has started it.
#   background.sh <folder for screenshots and logs>
# Exit 0: every check passed. 1: one failed, but the model is there. 2: no model.
set -uo pipefail
OUT=$1
mkdir -p "$OUT"
APP=com.whisper.app
MODEL=/data/data/$APP/files/models/gemma-4-e2b.litertlm
failed=0

log() { echo "$(date +%T) $*" | tee -a "$OUT/background.txt"; }
check() { # what, command...
  local what=$1; shift
  if "$@"; then log "ok    $what"; else log "FAIL  $what"; failed=1; fi
}
shot() { adb exec-out screencap -p > "$OUT/$1.png" 2>/dev/null || true; }
there() { [ -n "$(adb shell "ls $MODEL 2>/dev/null" | tr -d '\r')" ]; }
# Megabytes that have arrived. The size of the .part file does not say: it is
# written in several places at once. The downloader's own note does.
got() {
  if there; then echo 2482; return; fi
  adb shell "cat $MODEL.part.map 2>/dev/null" | tr -d '\r' | awk 'NR > 2 { s += $2 - $1 } END { printf "%d\n", s / 1000000 }'
}
grows() { # seconds, least MB
  local a b; a=$(got); sleep "$1"; b=$(got)
  log "      $a -> $b MB in $1 s"
  [ $((b - a)) -ge "$2" ]
}
rests() { # seconds
  local a b; a=$(got); sleep "$1"; b=$(got)
  log "      $a -> $b MB in $1 s"
  [ "$a" = "$b" ]
}
notes() { adb shell dumpsys notification --noredact | tr -d '\r' | grep -A60 "NotificationRecord.*pkg=$APP" | grep -E 'android\.(title|text|subText|progress)=' ; }
says() { # text, seconds to wait for it
  for _ in $(seq 1 "$2"); do
    if notes | grep -- "$1" > /dev/null; then notes | sed 's/^ */        /' | sort -u | tee -a "$OUT/background.txt"; return 0; fi
    sleep 1
  done
  log "      the notifications say:"; notes | tee -a "$OUT/background.txt"; return 1
}
shade() { adb shell cmd statusbar expand-notifications; sleep 3; }
unshade() { adb shell cmd statusbar collapse; sleep 1; }
flow() { maestro test ".github/smoke/$1.yaml" --test-output-dir "$OUT/$1"; }

adb shell dumpsys connectivity | grep -E 'NetworkAgentInfo|Active default' > "$OUT/network.txt" || true
check "it is downloading" grows 15 10

log "-- leaving the app"
adb shell input keyevent HOME; sleep 3
check "the notification shows the progress" says "Downloading Gemma 4 E2B" 10
shot 1-status-bar
shade; shot 2-progress; unshade
check "it goes on off screen" grows 40 40

log "-- the screen goes off, and the phone into deep sleep"
adb shell dumpsys battery unplug
adb shell input keyevent SLEEP; sleep 2
adb shell dumpsys deviceidle force-idle | tee -a "$OUT/background.txt"
check "it goes on in deep sleep" grows 60 60
adb shell dumpsys deviceidle unforce > /dev/null
adb shell dumpsys battery reset
adb shell input keyevent WAKEUP; sleep 1; adb shell wm dismiss-keyguard; sleep 2

log "-- Pause and Resume on the notification"
shade
check "Pause" flow pause
check "it says so" says "Gemma 4 E2B: paused" 5
sleep 3
check "nothing arrives" rests 10
shade; shot 3-paused
check "Resume opens the app and goes on" flow resume
check "it goes on" grows 20 10

log "-- Wi-Fi is lost and comes back"
adb shell input keyevent HOME
adb shell svc wifi disable
check "it waits for Wi-Fi" says "waiting for Wi-Fi" 30
shade; shot 4-waiting; unshade
check "nothing arrives over mobile data" rests 10
adb shell svc wifi enable
check "it goes on by itself" says "Downloading Gemma 4 E2B" 90
check "it does" grows 20 10

log "-- the app is killed"
adb shell "kill -9 \$(pidof $APP)"
sleep 5
if grows 60 10; then log "note  it went on without the app being opened"; else log "note  it did not go on by itself within a minute"; fi
adb shell monkey -p "$APP" -c android.intent.category.LAUNCHER 1 > /dev/null 2>&1
sleep 10
shot 5-opened-again
check "it goes on once the app is open" grows 30 10

log "-- finishing off screen"
adb shell input keyevent HOME
pkill -USR1 -f smoke/slow.py # from here as fast as it goes
last=-1; since=$(date +%s)
until there; do
  now=$(got); log "      $now MB"
  if [ "$now" != "$last" ]; then last=$now; since=$(date +%s); fi
  if [ $(($(date +%s) - since)) -ge 180 ]; then log "FAIL  it has stopped"; notes; shot stopped; exit 2; fi
  sleep 10
done
check "the notification says that it is ready" says "Gemma 4 E2B is ready" 15
shade; shot 6-ready
check "a tap on it opens the app" flow ready
shot 7-opened
unshade # still open when that failed, and then in the way of the chat
adb shell settings put global http_proxy :0
adb shell ls -la "/data/data/$APP/files/models/" | tee -a "$OUT/background.txt"
exit "$failed"
