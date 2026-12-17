"""Read the primary display's effective DPI without changing Windows settings."""

import argparse
import ctypes as c
from datetime import datetime, timezone
import json
from pathlib import Path


def measure():
    user = c.WinDLL("user32", use_last_error=True)
    user.SetThreadDpiAwarenessContext.restype = c.c_void_p
    previous = user.SetThreadDpiAwarenessContext(c.c_void_p(-4))  # Per-monitor aware v2
    if not previous:
        raise c.WinError(c.get_last_error())
    try:
        user.MonitorFromPoint.restype = c.c_void_p
        monitor = user.MonitorFromPoint(c.c_int64(0), 1)
        x, y = c.c_uint(), c.c_uint()
        result = c.windll.shcore.GetDpiForMonitor(c.c_void_p(monitor), 0, c.byref(x), c.byref(y))
        if result or not x.value or x.value != y.value:
            raise RuntimeError(f"Unexpected effective DPI result {result}, {x.value}, {y.value}")
        return {"pixels": [user.GetSystemMetrics(0), user.GetSystemMetrics(1)],
                "monitors": user.GetSystemMetrics(80), "dpi": [x.value, y.value],
                "scale_percent": 100 * x.value / 96}
    finally:
        user.SetThreadDpiAwarenessContext(c.c_void_p(previous))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=["before", "during", "after"])
    parser.add_argument("--dir", type=Path, default=Path("evidence/windows-125"))
    args = parser.parse_args()
    args.dir.mkdir(parents=True, exist_ok=True)
    baseline = args.dir / "before.json"
    display = measure()
    if args.phase != "before":
        initial = json.loads(baseline.read_text(encoding="utf8"))["display"]
        if args.phase == "during":
            initial.update(dpi=[120, 120], scale_percent=125)
        if display != initial:
            raise RuntimeError(f"Expected {initial}, measured {display}")
    record = {"time": datetime.now(timezone.utc).isoformat(), "display": display}
    print(json.dumps(record))
    with (args.dir / (args.phase + ".json")).open("x", encoding="utf8") as stream:
        json.dump(record, stream, indent=2)
        stream.write("\n")


if __name__ == "__main__":
    main()
