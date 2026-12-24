#!/usr/bin/env python3
"""Keep Android's hands off the host. patch.py <folder with the image's .rc files>

A privileged container sees the host's /proc/sysrq-trigger, /proc/sys and /sys.
Android believes the kernel is its own. When it shuts down or a service fails,
init may write to sysrq-trigger: kill every process, make every disk read-only,
crash. Its start scripts also change kernel settings, for example "crash on
every error". Two layers against that:
1. before any service runs, sysrq-trigger and /sys/power/state become an empty
   file, and /proc/sys read-only (except net, which is the container's own)
2. the lines that write there are commented out

Android refuses to start if it can't write the settings in DUMMIES, so for each
of those it gets a plain file of its own.
"""
import re, sys
from pathlib import Path

root = Path(sys.argv[1])
DUMMIES = {"vm/mmap_rnd_bits": "33", "kernel/unprivileged_bpf_disabled": "2"}
LAB = "/vendor/etc/android-lab"
GUARD = f"""on early-init
    # android-lab: the host's kernel is not ours (see patch.py)
    mount none {LAB}/empty /proc/sysrq-trigger bind
    mount none {LAB}/empty /sys/power/state bind
    mount none /proc/sys /proc/sys bind
    mount none /proc/sys/net /proc/sys/net bind
""" + "".join(f"    mount none {LAB}/{Path(d).name} /proc/sys/{d} bind\n" for d in DUMMIES) + """\
    mount none none /proc/sys remount bind ro
"""
HOST = re.compile(r"^\s*(write\s+(/proc/sys/(?!net/)|/sys/(kernel/mm|module|power|block)/)|start llkd)")

main = root / "system/etc/init/hw/init.rc"
text = main.read_text()
assert text.count("\non early-init\n") == 1, "init.rc does not look as expected"
if "android-lab:" not in text:
    main.write_text(text.replace("\non early-init\n", "\n" + GUARD, 1))

lab = root / LAB[1:]
lab.mkdir(exist_ok=True)
(lab / "empty").write_text("")
for d, value in DUMMIES.items():
    (lab / Path(d).name).write_text(value + "\n")

total = 0
for rc in sorted(root.rglob("*.rc")):
    lines = rc.read_text().splitlines(keepends=True)
    hits = [i for i, l in enumerate(lines) if HOST.match(l)]
    for i in hits:
        lines[i] = "    # android-lab: " + lines[i].lstrip()
    if hits:
        rc.write_text("".join(lines))
        print(f"{rc.relative_to(root)}: {len(hits)}")
    total += len(hits)
print(f"{total} lines taken out")
