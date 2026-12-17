"""Summarize P6 browser CSV and cumulative counters. Run from the project root."""

import argparse
import csv
from collections import Counter
import json
from math import ceil
from pathlib import Path
from statistics import median


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def percentile(values, fraction):
    return round(sorted(values)[ceil(len(values) * fraction) - 1], 3) if values else None


def summarize(root, limit, signatures, coordinates):
    directory = root / str(limit)
    manifest = read_json(directory / "manifest.json")
    assert manifest["finished"] and manifest["limit"] == limit
    assert manifest["end"]["memory"]["limit"] == manifest["start"]["memory"]["limit"] == limit * 1024 ** 2
    assert len(manifest["inputs"]) == 3 and all(i["state"] == "ready" for i in manifest["inputs"])
    assert not manifest["errors"] and manifest["before"] == manifest["after"]
    with (directory / "stops.csv").open(encoding="utf-8", newline="") as stream:
        rows = list(csv.DictReader(stream))
    runs = read_json(directory / "rounds.json")
    assert len(rows) == 150 * len(runs)
    metrics = []
    tracks = ("cold", "jumps", "revisit")
    modes = "ABC" if "D" in manifest else "ABCD"
    assert len(runs) == len(modes) * len(tracks)
    if "D" in manifest:
        assert not manifest["start"]["memory"]["available"] and manifest["D"]["status"] == "unavailable"
    assert {(r["strategy"], r["track"]) for r in runs} == {(s, t) for s in modes for t in tracks}
    for run in runs:
        mode, track = run["strategy"], run["track"]
        assert len(run["rounds"]) == 5
        stops = [r for r in rows if r["strategy"] == mode and r["track"] == track]
        for index, row in enumerate(stops):
            assert (int(row["round"]), int(row["stop"])) == (index // 30 + 1, index % 30 + 1)
            point = row["x"], row["y"]
            assert coordinates.setdefault((track, index % 30), point) == point
        for phase, first, last in (("cold", 1, 1), ("warm", 2, 5)):
            subset = [r for r in rows if r["strategy"] == mode and r["track"] == track
                      and first <= int(r["round"]) <= last]
            assert len(subset) == (last - first + 1) * 30
            counts = Counter(r["status"] for r in subset)
            assert set(counts) <= {"ready", "timeout", "failed", "superseded", "cancelled"}
            pairs, gaps = [], []
            for row in subset:
                if row["status"] != "ready":
                    continue
                key = row["x"], row["y"]
                pixels = row["left_pixels"], row["right_pixels"]
                assert all(pixels) and signatures.setdefault(key, pixels) == pixels, (key, mode, limit)
                left, right = float(row["left_ms"]), float(row["right_ms"])
                pairs.append(max(left, right))
                gaps.append(abs(left - right))
            end = run["rounds"][last - 1]
            start = run["rounds"][first - 2] if first > 1 else {"elapsed_ms": 0, "counters": {}}
            def delta(name):
                if mode == "A" or end["counters"] is None or start["counters"] is None:
                    return None
                return end["counters"].get(name, 0) - start["counters"].get(name, 0)
            requests = delta("requests")
            metrics.append({
                "limit_mib": limit, "mode": mode, "track": track, "cache": phase, "stops": len(subset),
                "ready": counts["ready"], "failed": counts["failed"], "timeout": counts["timeout"],
                "superseded": counts["superseded"], "cancelled": counts["cancelled"],
                "timeout_pct": round(100 * counts["timeout"] / len(subset), 3),
                "median_ms": round(median(pairs), 3) if pairs else None, "p95_ms": percentile(pairs, .95),
                "gap_median_ms": round(median(gaps), 3) if gaps else None, "gap_p95_ms": percentile(gaps, .95),
                "total_ms": round(end["elapsed_ms"] - start["elapsed_ms"], 3),
                "hit_pct": round(100 * delta("hits") / requests, 3) if requests else None,
                "requests": requests, "hits": delta("hits"), "obsolete_bytes": delta("obsolete_bytes"),
                "read_bytes": delta("read_bytes"), "queue_cancelled": delta("cancelled"),
            })
    print(limit, "MiB", len(rows), dict(Counter(row["status"] for row in rows)),
          "peak", manifest["end"]["memory"]["peak"], "bytes")
    return metrics


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path("evidence/p6"))
    args = parser.parse_args()
    signatures, coordinates = {}, {}
    manifests = [read_json(args.root / str(limit) / "manifest.json") for limit in (512, 1024)]
    for field in ("commit", "service", "chrome", "cache"):
        assert manifests[0][field] == manifests[1][field], field
    for field in ("sha256", "pixel_sha256"):
        assert [i[field] for i in manifests[0]["inputs"]] == [i[field] for i in manifests[1]["inputs"]]
    result = [record for limit in (512, 1024) for record in summarize(args.root, limit, signatures, coordinates)]
    with (args.root / "summary.csv").open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=result[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(result)
    print("Matched pixel signatures at", len(signatures), "distinct ready coordinates")


if __name__ == "__main__":
    main()
