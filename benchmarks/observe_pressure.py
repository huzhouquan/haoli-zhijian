"""Outside the unit, observe the backend's real PSI response over loopback."""

import json
import os
from pathlib import Path
import sys
import time
from urllib.request import Request, urlopen
from uuid import uuid4

MIB = 1024 ** 2


def api(route, body=None, method=None):
    req = Request("http://127.0.0.1:8000/api/" + route, method=method,
                  data=json.dumps(body).encode() if body is not None else None,
                  headers={"Content-Type": "application/json"})
    with urlopen(req, timeout=12) as response:
        raw = response.read()
        return json.loads(raw) if raw else None


def idle():
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        stats = api("tile-metrics")
        if not stats["running"] and not stats["queue"]:
            return stats
        time.sleep(.04)
    raise TimeoutError("Queue not empty")


def register(sid, revisions, epoch, visible, nearby):
    def pane(revision):
        return {"revision": revision["id"], "visible": visible, "nearby": nearby}
    api("tile-work/" + sid, {"epoch": epoch, "strategy": "D", "isolated": True,
                            "left": pane(revisions[0]), "right": pane(revisions[1])})
    return idle()


def check_prefetch(revisions, expected):
    sid = uuid4().hex
    level = revisions[0]["max_level"]
    before = idle()["total"].get("reads", 0)
    try:
        result = register(sid, revisions, 1, [[level, 0, 0]], [[level, 1, 0]])
        count = result["total"]["reads"] - before
        assert count == expected, (count, expected)
        return count
    finally:
        api("tile-work/" + sid, method="DELETE")


def main(limit, album_id):
    control = Path(Path("psi-control").read_text().strip())
    assert control.parent == Path.cwd() and control.name.startswith("psi-signals.")
    assert (control / "worker").read_text() == "/system.slice/haoli-p5-%d.service" % os.getuid()
    assert not (control / "start").exists()
    revisions = api("albums/" + album_id)["revisions"][-2:]
    assert all(r["width"] == 16384 and r["height"] == 16384 for r in revisions)
    root = Path("/sys/fs/cgroup" + (control / "worker").read_text())
    origin = time.monotonic()
    sid = uuid4().hex
    records = []
    output = {"limit_mib": limit, "samples": records, "prefetch_reads": []}
    path = control / "trace.json"

    def sample(phase):
        stats = api("tile-metrics")
        m = stats["memory"]
        assert m["available"] and m["limit"] == limit * MIB and m["version"] == 2
        events = dict(line.split() for line in m["events"].splitlines())
        assert int(events["oom_kill"]) == int(events["oom"]) == 0
        record = {"sec": round(time.monotonic() - origin, 3), "phase": phase,
                  "current": m["current"], "peak": m["peak"], "psi": m["psi_some_avg10"],
                  "stage": stats["pressure_stage"], "cache": stats["cache_bytes"],
                  "high": int(events["high"]), "oom_kill": int(events["oom_kill"]),
                  "some_us": int((root / "memory.pressure").read_text().splitlines()[0].split("total=")[1])}
        records.append(record)
        path.write_text(json.dumps(output, indent=2) + "\n")
        return record

    def until(phase, predicate, timeout):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if predicate(sample(phase)):
                return
            time.sleep(.5)
        raise TimeoutError(phase)

    try:
        output["prefetch_reads"].append(check_prefetch(revisions, 4))
        for epoch in range(1, 12):
            keys = [[revisions[0]["max_level"], i % 32, i // 32]
                    for i in range((epoch - 1) * 64, epoch * 64)]
            if register(sid, revisions, epoch, keys, [])["cache_bytes"] > 5 * MIB:
                break
        before = sample("primed")
        assert before["stage"] == 0 and before["cache"] > 4 * MIB
        (control / "start").touch()
        until("ramp", lambda r: r["stage"] == 2 and r["psi"] >= 5, 40)
        assert records[-1]["cache"] <= 4 * MIB
        output["prefetch_reads"].append(check_prefetch(revisions, 2))
        api("tile-work/" + sid, method="DELETE")
        (control / "ready").touch()
        until("hold", lambda r: (control / "stop").exists(), 145)
        until("recover", lambda r: (control / "done").exists() and r["stage"] == 0 and r["psi"] <= 1, 100)
        output["cycles"] = int((control / "done").read_text())
        output["prefetch_reads"].append(check_prefetch(revisions, 4))
        sample("restored")
        stages = [r["stage"] for i, r in enumerate(records) if not i or r["stage"] != records[i-1]["stage"]]
        assert stages == [0, 1, 2, 1, 0], stages
        assert max(r["peak"] for r in records) < limit * MIB * .85
        assert records[-1]["high"] > before["high"]
        print(limit, stages, output["prefetch_reads"], "peak PSI", max(r["psi"] for r in records))
    finally:
        (control / "stop").touch()
        api("tile-work/" + sid, method="DELETE")


if __name__ == "__main__":
    main(int(sys.argv[1]), sys.argv[2])
