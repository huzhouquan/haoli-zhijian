from dataclasses import dataclass
from pathlib import Path
import sys


def read(path):
    try:
        return path.read_text(encoding="ascii").strip()
    except (OSError, UnicodeError):
        return None


def integer(path):
    value = read(path)
    return int(value) if value and value.isdecimal() else None


def own_cgroup():
    if sys.platform != "linux":
        return None, None
    mounts = read(Path("/proc/self/mountinfo")) or ""
    groups = read(Path("/proc/self/cgroup")) or ""
    for version, filesystem in ((2, "cgroup2"), (1, "cgroup")):
        for line in mounts.splitlines():
            fields, separator, trailing = line.partition(" - ")
            if not separator:
                continue
            kind, _, options = trailing.split()
            if kind != filesystem or version == 1 and "memory" not in options.split(","):
                continue
            root, mount = (Path(field.replace("\\040", " ")) for field in fields.split()[3:5])
            for group in groups.splitlines():
                _, controllers, name = group.split(":", 2)
                if not (version == 2 and not controllers or version == 1 and "memory" in controllers.split(",")):
                    continue
                try:
                    path = mount / Path(name).relative_to(root)
                except ValueError:
                    continue
                if (path / ("memory.current" if version == 2 else "memory.usage_in_bytes")).exists():
                    return version, path
    return None, None


def psi_avg10(text):
    if not text:
        return None
    for line in text.splitlines():
        if line.startswith("some "):
            fields = dict(field.split("=", 1) for field in line.split()[1:] if "=" in field)
            try:
                value = float(fields["avg10"])
            except (KeyError, ValueError):
                return None
            return value if 0 <= value <= 100 else None
    return None


class MemoryProbe:
    def __init__(self):
        self.version, self.path = own_cgroup()

    def sample(self):
        version, path = self.version, self.path
        if not path:
            return {"version": None, "current": None, "limit": None, "events": None, "psi_some_avg10": None,
                    "available": False, "detail": "当前进程没有可读的 Linux 内存资源组"}
        modern = version == 2
        limit = integer(path / ("memory.max" if modern else "memory.limit_in_bytes"))
        current = integer(path / ("memory.current" if modern else "memory.usage_in_bytes"))
        pressure = psi_avg10(read(path / "memory.pressure")) if modern else None
        finite = limit if limit and limit < 1 << 60 else None
        available = bool(modern and finite and current is not None and pressure is not None)
        return {"version": version, "current": current, "limit": finite,
                "events": read(path / ("memory.events" if modern else "memory.failcnt")),
                "peak": integer(path / ("memory.peak" if modern else "memory.max_usage_in_bytes")),
                "swap_current": integer(path / "memory.swap.current") if modern else None,
                "swap_limit": read(path / "memory.swap.max") if modern else read(path / "memory.memsw.limit_in_bytes"),
                "psi_some_avg10": pressure, "available": available,
                "detail": "本应用资源组压力反馈可用" if available else "缺少 cgroup v2 有效内存上限或内存 PSI，采用固定预算"}


@dataclass
class PressureBudget:
    stage: int = 0
    changed_at: float = 0

    def update(self, sample, now):
        if not sample["available"]:
            self.stage = 0
            return
        ratio = sample["current"] / sample["limit"]
        stall = sample["psi_some_avg10"]
        if ratio >= 0.85 or stall >= 5:
            if self.stage < 2 and (self.stage == 0 or now - self.changed_at >= 2):
                self.stage += 1
                self.changed_at = now
        elif ratio <= 0.70 and stall <= 1 and self.stage and now - self.changed_at >= 8:
            self.stage -= 1
            self.changed_at = now
