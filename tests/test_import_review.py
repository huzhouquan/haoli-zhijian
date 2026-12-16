from hashlib import sha256
from io import BytesIO
import sqlite3
import time
from types import SimpleNamespace

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw
import pytest

from backend.capabilities import check_vips_png
from backend.main import app


def fixture_png():
    image = Image.new("RGB", (1031, 577), (246, 240, 222))
    draw = ImageDraw.Draw(image)
    draw.line(((20, 550), (1010, 50)), (25, 95, 75), width=13)
    for index, point in enumerate(((0, 0), (1030, 0), (0, 576), (1030, 576))):
        draw.point(point, (10 + 48 * index, 45, 125))
    data = BytesIO()
    image.save(data, "PNG")
    return image, data.getvalue()


def api_post(client, path, data):
    response = client.post(path, json=data)
    assert response.is_success, response.text
    return response.json()


def new_album(client, name="第一批图纸"):
    return api_post(client, "/api/albums", {"name": name})["id"]


def new_job(client, album, data, filename="与第一稿相同坐标的长中文图纸名称.png"):
    return api_post(client, f"/api/albums/{album}/imports", {"filename": filename, "size": len(data)})


def send(client, job, data):
    reply = client.put(f"/api/imports/{job['id']}/content", content=bytes(data))
    assert reply.status_code == 202, reply.text


def wait_job(client, job):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        status = client.get(f"/api/imports/{job['id']}").json()
        if status["state"] in ("ready", "failed", "cancelled"):
            return status
        time.sleep(0.08)
    raise AssertionError("job did not finish")


def data_root(monkeypatch, tmp_path):
    root = tmp_path / "project"
    monkeypatch.setenv("HAOLI_DATA_DIR", str(root))
    return root


requires_vips = pytest.mark.skipif(not check_vips_png().available, reason="requires --extra imaging-binary or system libvips")


@requires_vips
def test_import_tiles_review_undo_and_restart(monkeypatch, tmp_path):
    root = data_root(monkeypatch, tmp_path)
    expected, source = fixture_png()
    with TestClient(app) as client:
        album = new_album(client)
        assert client.patch(f"/api/albums/{album}", json={"name": "重命名后图册"}).json()["name"] == "重命名后图册"
        job = new_job(client, album, source)
        send(client, job, source)
        status = wait_job(client, job)
        assert status["state"] == "ready", status
        revision = client.get(f"/api/albums/{album}").json()["revision"]
        assert status["metrics"]["output_bytes"] > len(source)
        assert status["metrics"]["sampled_staging_peak_bytes"] >= len(source)
        assert not (root / "jobs" / job["id"]).exists()
        assert (root / "revisions" / revision["id"] / "original.png").read_bytes() == source
        image_url = f"/api/revisions/{revision['id']}"
        preview = Image.open(BytesIO(client.get(f"{image_url}/preview.png").content))
        assert max(preview.size) == 512
        top = revision["max_level"]
        for row in range(2):
            for col in range(3):
                response = client.get(f"{image_url}/tiles/{top}/{col}/{row}.png")
                x, y = col * 512, row * 512
                original = expected.crop((x, y, min(x + 512, 1031), min(y + 512, 577)))
                actual = Image.open(BytesIO(response.content))
                assert actual.size == original.size and actual.tobytes() == original.tobytes()
                assert response.headers["X-Haoli-Layer"] == "original"
                assert response.headers["X-Haoli-Pixel-SHA256"] == sha256(original.tobytes()).hexdigest()
        assert client.get(f"{image_url}/tiles/{top-1}/0/0.png").headers["X-Haoli-Layer"] == "preview"
        assert client.get(f"{image_url}/tiles/{top}/3/0.png").status_code == 404
        assert client.post(f"/api/albums/{album}/imports", json={"filename": "重复.png", "size": len(source)}).status_code == 409

        box = {"x0": 495, "x1": 530, "y0": 60, "y1": 160}
        area = api_post(client, f"{image_url}/regions", box)
        assert len(area["segments"]) == 2
        assert api_post(client, f"{image_url}/regions", box)["id"] == area["id"]
        assert client.post(f"{image_url}/regions", json={**box, "x1": 2000}).status_code == 422
        record = f"/api/regions/{area['id']}"
        assert client.put(f"{record}/annotation", json={"body": "请检查跨格线条。"}).json()["annotation"]["body"] == "请检查跨格线条。"
        action = {"action": "confirm", "col": 0, "row": 0, "zoom": 1, "level": top, "view": box}
        assert client.post(f"{record}/events", json={**action, "level": top - 1}).status_code == 409
        assert client.post(f"{record}/events", json={**action, "view": {**box, "x0": 505}}).status_code == 409
        tile = root / "revisions" / revision["id"] / "image_files" / str(top) / "0_0.png"
        renamed = tile.with_suffix(".missing")
        tile.rename(renamed)
        assert client.post(f"{record}/events", json=action).status_code == 409
        renamed.rename(tile)
        assert api_post(client, f"{record}/events", action)["state"] == "pending"
        assert api_post(client, f"{record}/events", action)["state"] == "pending"
        assert api_post(client, f"{record}/events", {**action, "col": 1})["state"] == "confirmed"
        assert api_post(client, f"{record}/events", {"action": "undo", "col": 1, "row": 0})["state"] == "pending"
        location = {"revision_id": revision["id"], "region_id": area["id"], "x": 520, "y": 140, "zoom": 1}
        assert client.put(f"/api/albums/{album}/location", json=location).status_code == 204

    with TestClient(app) as client:
        reopened = client.get(f"/api/albums/{album}").json()
        assert reopened["name"] == "重命名后图册" and reopened["pending_regions"] == 1
        assert all(reopened["location"][key] == value for key, value in location.items())
        restored = client.get(f"{image_url}/regions").json()[0]
        assert restored["annotation"]["body"] == "请检查跨格线条。"
        assert [entry["confirmed"] for entry in restored["segments"]] == [True, False]
    with sqlite3.connect(root / "app.sqlite3") as db:
        assert db.execute("SELECT COUNT(*) FROM review_events").fetchone()[0] == 3


@requires_vips
def test_failed_cancelled_and_interrupted_imports(monkeypatch, tmp_path):
    root = data_root(monkeypatch, tmp_path)
    _, source = fixture_png()
    with TestClient(app) as client:
        album = new_album(client)
        with monkeypatch.context() as disk:
            disk.setattr("backend.api.shutil.disk_usage", lambda _path: SimpleNamespace(free=1))
            response = client.post(f"/api/albums/{album}/imports", json={"filename": "空间不足.png", "size": len(source)})
            assert response.status_code == 507
            assert client.get(f"/api/albums/{album}").json()["job"] is None
        invalid = bytearray(source)
        invalid[-1] ^= 1
        first = new_job(client, album, invalid)
        send(client, first, invalid)
        assert wait_job(client, first)["state"] == "failed"
        assert client.get(f"/api/albums/{album}").json()["revision"] is None
        assert client.post(f"/api/imports/{first['id']}/retry").status_code == 202
        assert wait_job(client, first)["state"] == "failed"
        assert client.post(f"/api/imports/{first['id']}/cancel").json()["state"] == "cancelled"
        awaiting = new_job(client, album, source)
        assert client.post(f"/api/imports/{awaiting['id']}/cancel").json()["state"] == "cancelled"
        interrupted = new_job(client, album, source)

    # Persist precisely the state left when the process exits during native decoding.
    work = root / "jobs" / interrupted["id"]
    work.mkdir()
    (work / "input.png").write_bytes(source)
    (work / "build").mkdir()
    (work / "build" / "partial").touch()
    with sqlite3.connect(root / "app.sqlite3") as db:
        db.execute("UPDATE jobs SET state='processing' WHERE id=?", (interrupted["id"],))
    with TestClient(app) as client:
        restored = client.get(f"/api/imports/{interrupted['id']}").json()
        assert restored["state"] == "failed" and restored["has_source"]
        assert not (work / "build").exists()
        assert client.post(f"/api/imports/{interrupted['id']}/retry").status_code == 202
        assert wait_job(client, interrupted)["state"] == "ready"
