"""Create bounded, temporary demand only within the dedicated v2 test unit."""

import mmap
import os
from pathlib import Path
import sys
import time

MIB = 1024 * 1024


def main(control):
    group = "/system.slice/haoli-p5-%d.service" % os.getuid()
    if os.getuid() == 0 or Path("/proc/self/cgroup").read_text().strip() != "0::" + group:
        raise SystemExit("Run via pressure_scope.sh as the unprivileged project user")
    root = Path("/sys/fs/cgroup" + group)

    def counter(name):
        return int((root / ("memory." + name)).read_text())

    if counter("high") != 192 * MIB or counter("max") not in (512 * MIB, 1024 * MIB):
        raise SystemExit("Unexpected test limits")
    (control / "worker").write_text(group)
    until = time.monotonic() + 1500
    while not (control / "start").exists():
        if time.monotonic() > until:
            return
        time.sleep(.2)
    until = time.monotonic() + 180
    cycles = 0
    while time.monotonic() < until and not (control / "stop").exists():
        # Leave a quiet interval for the server to complete work between stalls.
        # Continuous overshoot can block even the pre-replay report request.
        burst_end = min(until, time.monotonic() + .28)
        # Private mappings force page faults. Bound both size and residence time.
        with mmap.mmap(-1, 176 * MIB, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS) as pages:
            for offset in range(0, len(pages), 2 * MIB):
                if (control / "stop").exists() or counter("current") >= 320 * MIB or time.monotonic() >= burst_end:
                    break
                for address in range(offset, offset + 2 * MIB, mmap.PAGESIZE):
                    pages[address] = 1
        cycles += 1
        time.sleep(.85)
    (control / "done").write_text(str(cycles))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
