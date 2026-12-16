from io import BytesIO
from pathlib import Path
import random
import sqlite3
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from backend.main import app
from backend.storage import MIGRATIONS
from pixel_oracle import compare
from test_import_review import api_post, data_root, new_album, requires_vips, send, wait_job


def image_bytes(image, compress=6):
    data = BytesIO()
    image.save(data, "PNG", compress_level=compress)
    return data.getvalue()


def import_draft(client, album, image, base=None, compress=6):
    data = image_bytes(image, compress)
    job = api_post(client, f"/api/albums/{album}/imports",
                   {"filename": "实际图稿.png", "size": len(data), "base_revision_id": base})
    send(client, job, data)
    return wait_job(client, job)


def plain_image(size=(1025, 517)):
    return Image.new("RGB", size, (240, 220, 210))


@requires_vips
def test_p3_detection_matches_independent_pixels(monkeypatch, tmp_path):
    root = data_root(monkeypatch, tmp_path)
    old = plain_image()
    new = old.copy()
    for pixel in [(0, 0), (512, 510), (511, 511), (512, 512), (513, 513), (1024, 516), (78, 205)]:
        new.putpixel(pixel, (240, 219, 210))
    before, after = tmp_path / "before.png", tmp_path / "after.png"
    old.save(before)
    new.save(after)
    expected = compare(before, after)
    with TestClient(app) as client:
        album = new_album(client)
        first = import_draft(client, album, old)
        invalid = import_draft(client, album, plain_image((99, 80)), first["revision_id"])
        assert invalid["state"] == "failed" and "尺寸" in invalid["error"]
        old_regions = f"/api/revisions/{first['revision_id']}/regions"
        linked_a = api_post(client, old_regions, {"x0": 77, "y0": 204, "x1": 80, "y1": 207})
        linked_b = api_post(client, old_regions, {"x0": 411, "y0": 301, "x1": 440, "y1": 330})
        with sqlite3.connect(root / "app.sqlite3") as db:
            db.execute("INSERT INTO region_links VALUES (?,?)", (linked_a["id"], linked_b["id"]))
        second = import_draft(client, album, new, first["revision_id"])
        assert second["state"] == "ready", second
        path = f"/api/comparisons/{second['revision_id']}"
        assert client.get(path).json()["state"] == "unverified"
        assert client.post(path + "/alignment", json={"old_id": "other", "decision": "aligned"}).status_code == 409
        detected = api_post(client, path + "/alignment", {"old_id": first["revision_id"], "decision": "aligned"})
        assert detected["state"] == "aligned"
        assert detected["changed_tiles"] == expected["tiles"]
        found = [{"bounds": item["bounds"], "pixels": item["pixels"]} for item in detected["items"] if item["kind"] == "pixel"]
        assert found == expected["groups"]
        assert any(item["kind"] == "neighbor" for item in detected["items"])
        assert any(item["kind"] == "association" and item["bounds"] == [411, 301, 440, 330] for item in detected["items"])

        third = import_draft(client, album, new, second["revision_id"], compress=1)
        assert third["state"] == "ready", third
        third_path = f"/api/comparisons/{third['revision_id']}"
        identical = api_post(client, third_path + "/alignment", {"old_id": second["revision_id"], "decision": "aligned"})
        assert identical["state"] == "aligned" and identical["changed_tiles"] == [] and identical["items"] == []
        with sqlite3.connect(root / "app.sqlite3") as db:
            db.execute("UPDATE tiles SET pixel_sha256=NULL WHERE revision_id=? AND level=11 AND col=0 AND row=0",
                       (third["revision_id"],))
        full = api_post(client, third_path + "/alignment", {"old_id": second["revision_id"], "decision": "aligned"})
        assert full["state"] == "full" and "摘要" in full["reason"]
        assert all(item["kind"] == "full" for item in full["items"])


@requires_vips
def test_p3_review_generation_visibility_and_repeat(monkeypatch, tmp_path):
    root = data_root(monkeypatch, tmp_path)
    left = plain_image((640, 520))
    right = left.copy()
    right.putpixel((390, 315), (0, 0, 0))
    with TestClient(app) as client:
        album = new_album(client)
        old = import_draft(client, album, left)["revision_id"]
        new = import_draft(client, album, right, old)["revision_id"]
        path = f"/api/comparisons/{new}"
        detected = api_post(client, path + "/alignment", {"old_id": old, "decision": "aligned"})
        item = detected["items"][0]
        common = {"session": uuid4().hex, "generation": 1, "version": detected["version"],
                  "old_id": old, "item": item["id"], "col": 1, "row": 1}
        frame = {"level": 10, "zoom": 1, "bounds": {"x0": 300, "y0": 250, "x1": 500, "y1": 490}, "tiles": [[0, 0]]}
        left_frame, right_frame = {**frame, "revision_id": old}, {**frame, "revision_id": new}
        body = {**common, "mode": "split", "left": left_frame, "right": right_frame}
        assert client.post(path + "/events", json=common).status_code == 409
        for invalid in ({"mode": "wipe"}, {"right": None}, {"right": {**right_frame, "level": 9}},
                        {"right": {**right_frame, "revision_id": old}}, {"right": {**right_frame, "tiles": []}},
                        {"right": {**right_frame, "bounds": {**frame["bounds"], "x0": 391}}}):
            assert client.post(path + "/view", json={**body, **invalid}).status_code == 409

        receipt = api_post(client, path + "/view", body)["evidence_id"]
        api_post(client, path + "/view", {**common, "generation": 2, "item": None, "mode": "wipe"})
        assert client.post(path + "/view", json=body).status_code == 409
        assert client.post(path + "/events", json={**common, "evidence_id": receipt}).status_code == 409
        receipt = api_post(client, path + "/view", {**body, "generation": 3})["evidence_id"]
        action = {**common, "generation": 3, "evidence_id": receipt}
        other = {**body, "session": uuid4().hex}
        late_receipt = api_post(client, path + "/view", other)["evidence_id"]
        native = root / "revisions" / new / "image_files" / "10" / "0_0.png"
        missing = native.with_suffix(".missing")
        native.replace(missing)
        assert client.post(path + "/events", json=action).status_code == 409
        missing.replace(native)
        assert len(api_post(client, path + "/events", action)["confirmed"]) == 1
        assert len(api_post(client, path + "/events", action)["confirmed"]) == 1
        assert api_post(client, path + "/events", {**action, "action": "undo"})["confirmed"] == []
        assert client.post(path + "/events", json=action).status_code == 409
        assert client.post(path + "/events", json={**other, "evidence_id": late_receipt}).status_code == 409
        full = api_post(client, path + "/alignment", {"old_id": old, "decision": "full"})
        assert full["state"] == "full" and full["version"] != common["version"]
        assert client.post(path + "/events", json=action).status_code == 409
    with sqlite3.connect(root / "app.sqlite3") as db:
        assert db.execute("SELECT count(*) FROM comparison_events").fetchone() == (2,)


@requires_vips
def test_p3_detects_global_translation(monkeypatch, tmp_path):
    data_root(monkeypatch, tmp_path)
    old = plain_image((400, 340))
    art = ImageDraw.Draw(old)
    rng = random.Random(7)
    for _ in range(45):
        x, y = rng.randrange(20, 358), rng.randrange(24, 292)
        art.rectangle((x, y, x+11, y+13), (30, 40, 60))
    shifted = plain_image(old.size)
    shifted.paste(old, (6, -5))
    with TestClient(app) as client:
        album = new_album(client)
        first = import_draft(client, album, old)["revision_id"]
        second = import_draft(client, album, shifted, first)["revision_id"]
        analysis = api_post(client, f"/api/comparisons/{second}/alignment", {"old_id": first, "decision": "aligned"})
        assert analysis["state"] == "full" and "整体偏移" in analysis["reason"]


def test_p2_persisted_records_survive_p3_migration(monkeypatch, tmp_path):
    root = data_root(monkeypatch, tmp_path)
    root.mkdir()
    with sqlite3.connect(root / "app.sqlite3") as db:
        db.executescript(Path(MIGRATIONS / "001.sql").read_text(encoding="utf-8"))
        db.execute("PRAGMA user_version=1")
        db.execute("INSERT INTO albums(id,name) VALUES ('album','旧数据')")
        db.execute("""INSERT INTO revisions VALUES ('original','album',1,'原稿.png',640,520,10,512,
                    'source','pixels','sha256-rgb8-tile-v1',1,CURRENT_TIMESTAMP)""")
        db.execute("INSERT INTO regions VALUES ('area','original',0,0,11,10,'区域 1')")
        db.execute("INSERT INTO annotations(region_id,body) VALUES ('area','保留批注')")
    with TestClient(app) as client:
        assert client.get("/api/albums/album").json()["revision"]["id"] == "original"
        assert client.get("/api/revisions/original/regions").json()[0]["annotation"]["body"] == "保留批注"
    with sqlite3.connect(root / "app.sqlite3") as db:
        assert db.execute("PRAGMA user_version").fetchone() == (3,)
        assert db.execute("PRAGMA foreign_key_check").fetchone() is None
