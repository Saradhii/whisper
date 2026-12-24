#!/usr/bin/env bash
# Start Android, use an app, then break Android on purpose. The machine must not notice.
set -euo pipefail
lab="$(dirname "$0")/android-lab"; mkdir -p out
d() { sudo docker exec android-lab "$@"; }
kernel() { sudo sysctl -a 2>/dev/null | grep -vE "^net\.|random\.(uuid|boot_id|entropy)|^fs\.(dentry|inode|file-nr|quota)|ns_last_pid|netfilter|sched_domain|nr_dirtied|pty.nr|cdrom"; }
alive() { systemctl is-system-running || true; systemctl is-active ssh docker | xargs echo "ssh, docker:"; findmnt -no OPTIONS / | cut -d, -f1; }

kernel > out/before.txt; time "$lab" start
echo "== settings of the machine that Android changed:"; kernel | diff out/before.txt - || true

echo "== the crash switch as Android sees it"
for p in 1 $(d pidof system_server) $(d pidof vold); do d sh -c "echo pid $p; grep -E ' /proc/(sys|sysrq)' /proc/$p/mounts"; done
[ "$(d stat -c %F /proc/sysrq-trigger | cut -d' ' -f1)" = regular ] || { echo "NOT PROTECTED"; exit 1; }
d sh -c 'echo c > /proc/sysrq-trigger; echo i > /proc/sysrq-trigger'
if d sh -c 'echo 1 > /proc/sys/kernel/panic_on_oops' 2>/dev/null; then echo "NOT PROTECTED"; exit 1; fi
alive

echo "== an app"
curl -sSLo out/app.apk https://github.com/Saradhii/whisper/releases/download/v2.0.1/whisper-v2.0.1.apk
time "$lab" install out/app.apk; rm out/app.apk
pkg=$("$lab" adb shell pm list packages -3 | tr -d '\r' | sed 's/package://' | head -1); echo "$pkg"
"$lab" open "$pkg"; sleep 12; "$lab" shot out/app.png; "$lab" ui | grep -oE 'text="[^"]+"' | head -20
"$lab" status

echo "== Android restarts itself"; "$lab" adb shell reboot || true; sleep 15; alive; "$lab" status
"$lab" start; "$lab" adb shell pm list packages -3
echo "== a vital service dies again and again"
for _ in 1 2 3 4 5 6; do d sh -c 'kill -9 $(pidof servicemanager)' 2>/dev/null || true; sleep 3; done; sleep 20; alive; "$lab" status
"$lab" stop; "$lab" start; "$lab" open "$pkg"; sleep 8; "$lab" shot out/again.png
echo "== save, load"; "$lab" save clean; "$lab" adb uninstall "$pkg"; "$lab" load clean; "$lab" adb shell pm list packages -3 | grep "$pkg"
"$lab" stop; alive
echo "== settings changed in the end:"; kernel | diff out/before.txt - || true
