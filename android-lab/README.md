# Android lab

An Android 14 that stays on an ARM server, so any agent on that server can
install an app, use it like a person would, and look at the result. Apps and
their data survive restarts.

## Use it

```sh
android-lab claim my-name        # one agent at a time; free again after 30 quiet minutes
android-lab start                # does nothing if it is already on
android-lab install app.apk      # arm64 or universal APK
android-lab open com.example.app
android-lab shot screen.png      # then look at the picture
android-lab ui                   # what is on screen, with positions to tap
android-lab tap 360 1200
android-lab text "hello there"
android-lab key ENTER            # or BACK, HOME
android-lab log com.example.app
android-lab release
```

The screen is 720 x 1560. `android-lab adb ...` takes any adb command.

A clean start for one app: `android-lab adb shell pm clear <package>`.
Before a risky test: `android-lab save before`, later `android-lab load before`.
A new, empty Android: `android-lab reset`. That removes every app and its data,
so claim the lab first. The state before the last `load` or `reset` stays in
`/srv/android-lab/previous`.

Check an app by reading its screenshots, not only by commands that succeed.
Turn Android off with `android-lab stop` when nobody needs it: it uses about
2 GB of memory.

## What it is not

- No phone speed, no graphics chip. Never judge performance here.
- No Google Play services, camera, SIM or fingerprint reader.
- The Android build tools do not run on ARM Linux. Build the APK elsewhere
  (GitHub Actions, or a cloud session) and download it here.

## Rules

- **Never start another Android image on this server, and never `docker run
  --privileged` one.** The ordinary image can take the whole server down; see below.
- adb gives full control without a password. It listens on 127.0.0.1 only. Keep it so.
- Other services run on the same server. Keep the memory limit and the
  low CPU priority.

## How it works

It is [redroid](https://github.com/remote-android/redroid-doc): Android in a
Docker container, on the server's own kernel, using the kernel's `binder`
driver. For that it needs a privileged container, and Android believes the
kernel is its own. When it shuts down or one of its vital services fails, it
may write to `/proc/sysrq-trigger`: kill every process, make every disk
read-only, crash. In a privileged container that hits the server. `patch.py` puts
an empty file in that place, makes the kernel settings read-only for Android
and takes the lines out that change them. The `Dockerfile` pins the image, so
an update cannot undo it. One setting still changes, because Android sets it before
anything else: `kernel.kptr_restrict` becomes 2, which only hides more from
other programs.

While Android is on, `start` also sets `fs.suid_dumpable` to 0, the kernel's
default and what phones have; `stop` puts the old value back. Ubuntu's 2 (for
its crash reports) makes Android kill its own network process, and then itself,
whenever an app stops responding.

`rehearse.sh` proves it: it starts Android, uses an app, breaks Android on
purpose, and compares the server before and after. Run it after any change,
on a machine that may crash.

**The driver.** Ubuntu 22.04's own `binder_linux` crashes the server's kernel
within a second of Android starting. In `binder_transaction()` it declares
`struct lsmcontext lsmctx;`, never clears it, and then copies from the address
it finds there. The 24.04 build is not affected, because its newer compiler
clears such memory. So `build` makes the driver from Ubuntu's own source with
that one line fixed, and puts it in `/lib/modules/<kernel>/updates`, where it is
used instead of Ubuntu's. Ubuntu updates its kernel by itself, and a driver
belongs to one kernel version: `start` makes a new one when it is missing.

If the kernel reports an error while Android starts, `start` turns Android off
again. After such an error it refuses to run until the server was restarted.

If the server crashes anyway, `kernel.panic = 10` restarts it after ten
seconds. `start` refuses to run without it.

Data: `/srv/android-lab`. Settings: `ANDROID_LAB_MEMORY` (6g),
`ANDROID_LAB_DATA`, `ANDROID_LAB_PORT` (5555), `ANDROID_LAB_WAIT` (180 seconds).
