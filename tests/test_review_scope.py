"""Independent expectations for local and full review, including partial edge tiles."""

import json
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image

from backend.main import app
from test_comparison import import_draft
from test_import_review import api_post, data_root, new_album, requires_vips


def exercise(client, first, second, dirty, remote, issue):
    album = new_album(client)
    old = import_draft(client, album, first)["revision_id"]
    width, height = first.size
    grid = {(x // 512, y // 512) for x in range(0, width, 512) for y in range(0, height, 512)}
    level = (max(first.size) - 1).bit_length()
    base = f"/api/revisions/{old}"
    for col, row in sorted(grid):
        box = {"x0": col * 512, "y0": row * 512, "x1": min((col + 1) * 512, width),
               "y1": min((row + 1) * 512, height)}
        region = api_post(client, base + "/regions", box)
        record = api_post(client, f"/api/regions/{region['id']}/events", {
            "action": "confirm", "col": col, "row": row, "view": box, "zoom": 1, "level": level})
        assert record["state"] == "confirmed"
    if remote:
        def corner(point):
            x, y = point[0] * 512, point[1] * 512
            return [x, y, x + 1, y + 1]
        api_post(client, base + "/handoff/links", {"source": corner(min(dirty)), "target": corner(remote)})
    api_post(client, base + "/handoff/issues", {"col": issue[0], "row": issue[1], "action": "return",
                                               "body": "请复核标记", "request_id": uuid4().hex})
    new = import_draft(client, album, second, old)["revision_id"]
    required = {point for point in grid if any(max(abs(x - point[0]), abs(y - point[1])) <= 1 for x, y in dirty)}
    required.add(issue)
    if remote:
        required.add(remote)
    measurements = []
    for decision in ("aligned", "full"):
        comparison = api_post(client, f"/api/comparisons/{new}/alignment", {"old_id": old, "decision": decision})
        if decision == "aligned":
            assert set(map(tuple, comparison["changed_tiles"])) == dirty
        view = client.get(f"/api/revisions/{new}/handoff").json()
        states = {(cell["col"], cell["row"]): cell["state"] for cell in view["cells"]}
        assert set(states) == grid
        todo = {key for key, value in states.items() if value in {"pending", "recheck", "awaiting_reply"}}
        carried = {key for key, value in states.items() if value == "carried"}
        expected = required if decision == "aligned" else grid
        counts = {"mode": decision, "size": first.size, "cells": len(grid), "changed": len(dirty),
                  "review": len(todo), "missed": len(required - todo), "unsafe_carry": len(carried & expected),
                  "false_confirm": sum(state == "confirmed" for state in states.values()),
                  "extra": len(todo - required), "unresolved": sum(i["state"] != "closed" for i in view["issues"])}
        measurements.append(counts)
        assert todo == expected and carried == grid - expected
        assert states[issue] == "awaiting_reply" and counts["unresolved"] == 1
        assert not any(counts[k] for k in ("missed", "unsafe_carry", "false_confirm"))
    return measurements


@requires_vips
def test_p6_full_vs_local(monkeypatch, tmp_path):
    data_root(monkeypatch, tmp_path)
    samples = Path("frontend/public/samples/campus")
    oracle = json.loads(Path("tests/campus_changes.json").read_text(encoding="utf8"))["measurements"]["2048"]
    rows = []
    with TestClient(app) as client:
        for pair in oracle:
            dirty = {tuple(pt) for change in pair["changes"] for pt in change["tiles"]}
            with Image.open(samples / f"campus-v{pair['from']}.png") as old, Image.open(
                    samples / f"campus-v{pair['to']}.png") as new:
                rows.extend(exercise(client, old, new, dirty, None, (3, 0)))
        old = Image.new("RGB", (2051, 2053), (45, 90, 180))
        for pixel in ((2050, 2052), (1025, 1025)):
            new = old.copy()
            new.putpixel(pixel, (45, 91, 180))
            rows.extend(exercise(client, old, new, {(pixel[0] // 512, pixel[1] // 512)}, (0, 0), (0, 4)))
    print(json.dumps(rows))
