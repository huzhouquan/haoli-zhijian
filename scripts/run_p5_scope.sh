#!/usr/bin/env bash
set -euo pipefail

action=${1:-evidence}
limit=${2:-512M}
unit="haoli-p5-$(id -u).service"
sudo_prompt='[sudo] Enter the openEuler password for %u: '

case "$action" in
  start)
    case "$limit" in 512M|1G) ;; *) echo 'Use 512M or 1G.' >&2; exit 2 ;; esac
    if systemctl is-active --quiet "$unit"; then
      echo "$unit is already running." >&2
      exit 1
    fi
    test -x "$PWD/.venv/bin/python"
    mkdir -p "$PWD/data/p5-scope"
    control=()
    if test -f /sys/fs/cgroup/cgroup.controllers; then
      control+=("--property=MemoryMax=$limit" --property=MemorySwapMax=0)
    elif findmnt -n -t cgroup -o OPTIONS | tr ',' '\n' | grep -x memory >/dev/null; then
      control+=("--property=MemoryLimit=$limit")
    else
      echo 'Application memory controller is unavailable.' >&2
      exit 1
    fi
    sudo -p "$sudo_prompt" systemd-run --unit="$unit" --collect --uid="$(id -u)" --gid="$(id -g)" \
      --property=MemoryAccounting=yes --property=CPUAccounting=yes --property=RuntimeMaxSec=1800 \
      "${control[@]}" --working-directory="$PWD" --setenv="HAOLI_DATA_DIR=$PWD/data/p5-scope" \
      /usr/bin/bash -c 'exec "$1" -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --no-access-log' haoli "$PWD/.venv/bin/python"
    sleep 1
    if ! systemctl is-active --quiet "$unit"; then
      journalctl -u "$unit" -n 10 --no-pager >&2
      exit 1
    fi
    ;;
  evidence)
    systemctl show "$unit" -p ActiveState -p SubState -p ControlGroup -p MainPID -p MemoryAccounting \
      -p MemoryMax -p MemoryLimit -p MemoryCurrent -p MemoryPeak -p MemorySwapMax -p CPUAccounting
    pid=$(systemctl show "$unit" -p MainPID --value)
    if test "$pid" -le 0; then exit 1; fi
    printf '\nApplication PID and membership\n'
    cat "/proc/$pid/cgroup"
    awk '/^Cpus_allowed_list:/ {print}' "/proc/$pid/status"
    printf '\nSystem swap (KiB)\n'
    awk '/^SwapTotal:|^SwapFree:/ {print}' /proc/meminfo
    printf '\nActual service API memory counters\n'
    "$PWD/.venv/bin/python" -c 'import json,urllib.request; data=json.load(urllib.request.urlopen("http://127.0.0.1:8000/api/tile-metrics",timeout=5)); print(json.dumps(data["memory"],indent=2,ensure_ascii=False)); assert data["memory"]["limit"], "Effective memory limit unavailable"'
    printf '\nImport worker membership recorded at spawn\n'
    "$PWD/.venv/bin/python" - "$pid" <<'PY'
import json
from pathlib import Path
import sqlite3
import sys

def memory_group(lines):
    for line in lines:
        _, controller, group = line.split(":", 2)
        if not controller or "memory" in controller.split(","):
            return group

parent = memory_group(Path(f"/proc/{sys.argv[1]}/cgroup").read_text().splitlines())
with sqlite3.connect("file:data/p5-scope/app.sqlite3?mode=ro", uri=True) as db:
    imports = []
    for filename, item in db.execute("SELECT filename,metrics FROM jobs WHERE state='ready' ORDER BY rowid"):
        metrics = json.loads(item)
        group = memory_group(metrics.get("engine_cgroup", []))
        imports.append({"filename": filename, "engine_group": group, "same_group": bool(group and group == parent)})
print(json.dumps({"backend_group": parent, "imports": imports}, ensure_ascii=False, indent=2))
assert all(job["same_group"] for job in imports), "Import worker did not inherit the application memory cgroup"
PY
    ;;
  stop)
    pid=$(systemctl show "$unit" -p MainPID --value)
    if test "$pid" -gt 0; then
      owner=$(systemctl show "$unit" -p User --value)
      if test "$owner" != "$(id -u)" && test "$owner" != "$(id -un)"; then exit 1; fi
      kill -TERM "$pid"
      for attempt in $(seq 1 30); do
        if ! systemctl is-active --quiet "$unit"; then break; fi
        sleep 1
      done
      if systemctl is-active --quiet "$unit"; then exit 1; fi
    fi
    systemctl show "$unit" -p LoadState -p ActiveState -p MainPID -p ControlGroup
    ;;
  *) printf '%s\n' 'Usage: bash scripts/run_p5_scope.sh {start [512M|1G]|evidence|stop}' >&2; exit 2 ;;
esac
