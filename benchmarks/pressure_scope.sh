#!/usr/bin/env bash
# Same application and hard limit as run_p5_scope.sh. Only this transient unit is throttled.
set -euo pipefail
limit=${1:?Pass 512M or 1G}
case "$limit" in 512M|1G) ;; *) exit 2 ;; esac
test -f /sys/fs/cgroup/cgroup.controllers
test -x .venv/bin/python
test -s data/p5-scope/app.sqlite3
unit="haoli-p5-$(id -u).service"
if systemctl is-active --quiet "$unit"; then exit 1; fi
control=$(mktemp -d "$PWD/psi-signals.XXXXXXXX")
printf '%s\n' "$control" > psi-control
sudo -p '[sudo] Password for %u: ' systemd-run --unit="$unit" --collect --uid="$(id -u)" --gid="$(id -g)" \
  --property=MemoryAccounting=yes --property=CPUAccounting=yes --property=RuntimeMaxSec=1800 \
  --property="MemoryMax=$limit" --property=MemoryHigh=192M --property=MemorySwapMax=0 \
  --working-directory="$PWD" --setenv="HAOLI_DATA_DIR=$PWD/data/p5-scope" \
  /usr/bin/bash -c '"$1" benchmarks/pressure_worker.py "$2" & exec "$1" -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --no-access-log' haoli "$PWD/.venv/bin/python" "$control"
sleep 2
systemctl is-active --quiet "$unit"
