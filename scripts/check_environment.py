import json
import os
from pathlib import Path
import platform
import shutil
import sys

from backend.capabilities import check_sqlite, check_vips_png


def check_linux_file(path: str) -> dict[str, str]:
    if sys.platform != "linux":
        return {"status": "未测", "detail": "此检查需要 Linux"}

    try:
        with Path(path).open(encoding="utf-8") as file:
            file.readline()
    except OSError as error:
        return {"status": "不可用", "detail": f"{path}: {error.strerror}"}
    return {"status": "可用", "detail": f"{path} 可读"}


def main() -> None:
    if sys.platform == "linux":
        os_name = platform.freedesktop_os_release().get("PRETTY_NAME", platform.system())
        ram_bytes = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
    else:
        os_name = platform.platform()
        ram_bytes = None

    disk = shutil.disk_usage(Path(__file__).resolve().parents[1])
    sqlite = check_sqlite()
    vips_png = check_vips_png()
    print(json.dumps({
        "os": os_name,
        "kernel": platform.release() if sys.platform == "linux" else platform.version(),
        "architecture": platform.machine(),
        "logical_cpus": os.cpu_count(),
        "ram_bytes": ram_bytes,
        "project_filesystem": {"total_bytes": disk.total, "free_bytes": disk.free},
        "python": platform.python_version(),
        "sqlite": {"status": "可用" if sqlite.available else "不可用", "detail": sqlite.detail},
        "libvips_png": {"status": "可用" if vips_png.available else "不可用", "detail": vips_png.detail},
        "cgroup_v2": check_linux_file("/sys/fs/cgroup/cgroup.controllers"),
        "memory_psi": check_linux_file("/proc/pressure/memory"),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
