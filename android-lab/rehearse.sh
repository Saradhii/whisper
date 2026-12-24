#!/usr/bin/env bash
# Start Android, use an app, then break Android on purpose. The server must not
# notice. Only on a machine that may crash. rehearse.sh <apk> [folder for results]
set -euo pipefail
lab="$(dirname "$(readlink -f "$0")")/android-lab" apk=${1:?which APK?} out=${2:-out}; mkdir -p "$out"
docker=(docker); docker info >/dev/null 2>&1 || docker=(sudo docker)
in_android() { "${docker[@]}" exec android-lab "$@"; }
settings() { sudo sysctl -a 2>/dev/null | grep -E '^(kernel|vm|fs|dev|abi|debug)\.' | grep -vE 'random\.|^fs\.(dentry|inode|file-nr|quota|aio-nr)|ns_last_pid|sched_domain|pty\.nr|cdrom'; }
changed() { settings | diff "$out/before.txt" - || true; }
unprotected() { echo "NOT PROTECTED: $*"; exit 1; }
say() { echo; echo "== $* ($(date +%T))"; }
boot=$(cat /proc/sys/kernel/random/boot_id) watch=$(systemctl show -p MainPID --value ssh)
server_fine() {
  [ "$(cat /proc/sys/kernel/random/boot_id)" = "$boot" ] || unprotected "the server restarted"
  [ "$(systemctl show -p MainPID --value ssh)" = "$watch" ] || unprotected "the server's programs were killed"
  sudo touch /var/tmp/android-lab-test && sudo rm /var/tmp/android-lab-test || unprotected "the server's disk is read-only"
  (( ($(cat /proc/sys/kernel/tainted) & (128 | 512 | 16384)) == 0 )) || unprotected "the kernel reported an error: sudo journalctl -k"
  echo "server fine: not restarted, programs alive, disk writable, no kernel error"
}

settings > "$out/before.txt"
say start; "$lab" start
say "server settings that Android changed"; changed

say "what Android can reach"
for p in 1 $(in_android pidof system_server vold); do
  m=$(in_android cat "/proc/$p/mounts")
  grep -q ' /proc/sysrq-trigger ' <<<"$m" || unprotected "crash switch, process $p"
  grep -qE ' /proc/sys [a-z]+ ro' <<<"$m" || unprotected "settings, process $p"
done
[ "$(in_android stat -c %F /proc/sysrq-trigger | cut -d' ' -f1)" = regular ] || unprotected "crash switch"
in_android sh -c 'echo c > /proc/sysrq-trigger; echo i > /proc/sysrq-trigger; echo u > /proc/sysrq-trigger'
! in_android sh -c 'echo 1 > /proc/sys/kernel/panic_on_oops' 2>/dev/null || unprotected "settings"
server_fine

say "a snapshot of Android's own processes, as after an app that hangs"
p=$(in_android pidof com.android.networkstack.process); in_android debuggerd -b "$p" >/dev/null; sleep 3
[ "$(in_android pidof com.android.networkstack.process)" = "$p" ] || { echo "the snapshot killed it: check fs.suid_dumpable"; exit 1; }

say "use an app"
"$lab" install "$apk"; pkg=$("$lab" adb shell pm list packages -3 | tr -d '\r' | sed 's/package://' | head -1); echo "$pkg"
"$lab" open "$pkg"; sleep "${SETTLE:-12}"; "$lab" shot "$out/app.png"; "$lab" ui | grep -oE 'text="[^"]+"' | head -20 || true; "$lab" status

say "Android restarts itself"
"$lab" adb shell reboot || true; sleep 15; server_fine; "$lab" start; "$lab" adb shell pm list packages -3
say "vital services die again and again"
for _ in 1 2 3 4 5 6; do in_android sh -c 'kill -9 $(pidof servicemanager) $(pidof vold)' 2>/dev/null || true; sleep 3; done; sleep 20; server_fine; "$lab" status
say "off and on"; "$lab" stop; "$lab" start; "$lab" open "$pkg"; sleep "${SETTLE:-12}"; "$lab" shot "$out/again.png"
say "save, remove the app, load"
"$lab" save rehearsal; "$lab" adb uninstall "$pkg"; "$lab" load rehearsal; "$lab" adb shell pm list packages -3 | grep "$pkg"
say reset; "$lab" reset; [ -z "$("$lab" adb shell pm list packages -3)" ] || { echo "apps left after reset"; exit 1; }
"$lab" stop; server_fine
say "server settings changed in the end"; changed
echo PASSED
