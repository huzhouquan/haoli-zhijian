from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sqlite3
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image

from backend.handoff import change_scope, confirmation
from backend.main import app
from test_comparison import import_draft
from test_import_review import api_post, data_root, new_album, requires_vips


def test_p4_interior_corner_and_direct_links():
    grid = {(col, row) for col in range(5) for row in range(5)}
    center = change_scope({(2, 2)}, grid, {})
    edge = change_scope({(4, 4)}, grid, {})
    assert set(center) == {(col, row) for col in range(1, 4) for row in range(1, 4)}
    assert set(edge) == {(3, 3), (4, 3), (3, 4), (4, 4)}
    assert center[2, 2] == [{"code": "changed", "origin": [2, 2]}]
    link = {"link_id": "alpha", "source": [1025, 1025, 1060, 1060],
            "target": [2300, 2300, 2340, 2340], "bidirectional": True}
    linked = change_scope({(2, 2)}, grid, {"alpha": link})
    assert set(linked) - set(center) == {(4, 4)}
    assert linked[4, 4][0]["link_id"] == "alpha"
    assert change_scope({(4, 4)}, grid, {"alpha": link})[2, 2][0]["code"] == "association"


def test_p4_coverage_requires_every_pixel_and_later_evidence_after_undo():
    bounds = [0, 0, 512, 512]
    events = [{"id": 1, "action": "confirm", "bounds": [0, 0, 300, 512]},
              {"id": 2, "action": "confirm", "bounds": [299, 0, 512, 512]}]
    assert confirmation(bounds, events, 0) == events
    assert confirmation(bounds, events, 1) == []
    events.append({"id": 3, "action": "undo", "bounds": [2, 2, 3, 3]})
    assert confirmation(bounds, events, 0) == []
    events.append({"id": 4, "action": "confirm", "bounds": [2, 2, 3, 3]})
    assert [event["id"] for event in confirmation(bounds, events, 0)] == [1, 2, 4]


def workflow(client, revision):
    response = client.get(f"/api/revisions/{revision}/handoff")
    assert response.is_success, response.text
    return response.json()


def cell(view, col, row):
    return next(cell for cell in view["cells"] if (cell["col"], cell["row"]) == (col, row))


def region(client, revision, col, row, half=False):
    x, y = col * 512, row * 512
    return api_post(client, f"/api/revisions/{revision}/regions",
                    {"x0": x, "y0": y, "x1": x + (256 if half else 512), "y1": y + 512})


def first_action(client, area, action="confirm"):
    part = area["segments"][0]
    return api_post(client, f"/api/regions/{area['id']}/events",
                    {"action": action, "col": part["col"], "row": part["row"], "level": 12, "zoom": 1,
                     "view": {field: part[field] for field in ("x0", "y0", "x1", "y1")},
                     "expected_event": part["event_id"]})


def issue_body(col, row, action, text, issue=None):
    return {"col": col, "row": row, "action": action, "body": text, "request_id": uuid4().hex,
            "issue_id": issue["issue_id"] if issue else None, "expected_event": issue["id"] if issue else None}


def comparison_receipt(client, path, old, new, alignment, col, row, part):
    x, y = col * 2 + part % 2, row * 2 + part // 2
    common = {"session": uuid4().hex, "generation": 1, "version": alignment["version"],
              "old_id": old, "item": f"grid-{col}-{row}", "col": x, "row": y}
    frame = {"level": 12, "zoom": 1, "tiles": [[col, row]],
             "bounds": {"x0": x * 256, "y0": y * 256, "x1": (x + 1) * 256, "y1": (y + 1) * 256}}
    receipt = api_post(client, path + "/view", {**common, "mode": "split",
                       "left": {**frame, "revision_id": old}, "right": {**frame, "revision_id": new}})
    return {**common, **receipt}


@requires_vips
def test_p4_three_drafts_persistence_and_reports(monkeypatch, tmp_path):
    root = data_root(monkeypatch, tmp_path)
    first_img = Image.new("RGB", (2560, 2560), (20, 140, 210))
    second_img = first_img.copy()
    second_img.putpixel((650, 650), (240, 240, 0))
    third_img = first_img.copy()
    third_img.putpixel((2242, 100), (220, 0, 10))
    private_text = '校验<script>alert("交接")</script>&\n' + "长中文批注" * 130
    with TestClient(app) as client:
        album = new_album(client)
        first = import_draft(client, album, first_img)["revision_id"]
        assert workflow(client, first)["counts"]["pending"] == 25
        for point in [(0, 4), (1, 4), (1, 1), (4, 4), (0, 3)]:
            area = first_action(client, region(client, first, *point))
            if point == (1, 4):
                first_action(client, area, "undo")
        first_action(client, region(client, first, 3, 4, half=True))
        issue_path = f"/api/revisions/{first}/handoff/issues"
        first_return = issue_body(0, 3, "return", private_text)
        with ThreadPoolExecutor(2) as threads:
            writes = list(threads.map(lambda _: client.post(issue_path, json=first_return), range(2)))
        assert all(response.is_success for response in writes)
        assert len(writes[1].json()["issues"]) == 1
        assert cell(workflow(client, first), 0, 3)["state"] == "awaiting_reply"
        links = api_post(client, f"/api/revisions/{first}/handoff/links",
                         {"source": [600, 600, 690, 690], "target": [2150, 2150, 2190, 2190]})
        linked = links["links"][0]["link_id"]

        second = import_draft(client, album, second_img, first)["revision_id"]
        path = f"/api/comparisons/{second}"
        assert client.post(issue_path, json=first_return).status_code == 409
        result = api_post(client, path + "/alignment", {"old_id": first, "decision": "aligned"})
        assert result["changed_tiles"] == [[1, 1]]
        view = workflow(client, second)
        assert sum(any(reason["code"] in {"changed", "neighbor"} for reason in item["reasons"]) for item in view["cells"]) == 9
        assert cell(view, 4, 4)["reasons"][0]["link_id"] == linked
        assert cell(view, 4, 4)["state"] == "recheck"
        assert cell(view, 0, 4)["state"] == "carried"
        for point in [(1, 4), (2, 4), (3, 4)]:
            assert cell(view, *point)["state"] == "recheck"
        assert cell(view, 0, 3)["state"] == "awaiting_reply"
        reply_path = f"/api/revisions/{second}/handoff/issues"
        pending_action = comparison_receipt(client, path, first, second, result, 0, 3, 0)
        reply = issue_body(0, 3, "reply", "已答复，等待按原图再看。", view["issues"][0])
        answered = api_post(client, reply_path, reply)["issues"][0]
        assert client.post(path + "/events", json=pending_action).status_code == 409
        close = issue_body(0, 3, "close", "", answered)
        assert client.post(reply_path, json=close).status_code == 409
        assert client.post(reply_path, json={**reply, "request_id": uuid4().hex}).status_code == 409
        for point in [(0, 3), (1, 1)]:
            for part in range(4):
                action = comparison_receipt(client, path, first, second, result, *point, part)
                if point == (1, 1) and part == 0:
                    with ThreadPoolExecutor(2) as threads:
                        clicks = list(threads.map(lambda _: client.post(path + "/events", json=action), range(2)))
                    assert all(response.is_success for response in clicks)
                    assert len([stamp for stamp in clicks[1].json()["confirmed"] if stamp["item"] == "grid-1-1"]) == 1
                else:
                    api_post(client, path + "/events", action)
        assert cell(workflow(client, second), 0, 3)["state"] == "recheck"
        closed = api_post(client, reply_path, close)
        assert cell(closed, 0, 3)["state"] == "confirmed"
        reopened = api_post(client, reply_path, issue_body(0, 3, "reopen", "重新检查描边。", closed["issues"][0]))
        assert cell(reopened, 0, 3)["state"] == "awaiting_reply"
        assert cell(reopened, 1, 1)["state"] == "confirmed"
        assert client.delete(f"/api/revisions/{second}/handoff/links/{linked}").is_success
        assert not workflow(client, second)["links"]
        assert workflow(client, first)["links"][0]["link_id"] == linked

        third = import_draft(client, album, third_img, second)["revision_id"]
        path3 = f"/api/comparisons/{third}"
        api_post(client, path3 + "/alignment", {"old_id": second, "decision": "aligned"})
        assert client.post(path + "/events", json=action).status_code == 409
        assert client.post(path + "/alignment", json={"old_id": first, "decision": "full"}).status_code == 409
        view = workflow(client, third)
        carried = cell(view, 0, 4)
        assert (carried["state"], carried["carry_chain"], carried["origin"]["number"]) == ("carried", [1, 2, 3], 1)
        assert set(tuple(point) for point in view["changed_tiles"]) == {(1, 1), (4, 0)}
        assert cell(view, 1, 1)["state"] == "recheck"
        assert cell(view, 0, 3)["state"] == "awaiting_reply"
        assert {item["id"] for item in view["cells"] if item["state"] in {"confirmed", "carried"}} == {"grid-0-4"}
        report = api_post(client, f"/api/revisions/{third}/reports", {})
        payload = client.get(report["json"]).json()
        rendered = client.get(report["html"]).text
        assert payload["has_pending"] and payload["counts"] == view["counts"]
        assert payload["cells"] == view["cells"] and payload["issues"] == view["issues"]
        assert any(image["png"].startswith("data:image/png;base64,") for item in payload["details"] for image in item["images"])
        assert "仍有待办" in rendered and "第 1 稿 → 第 2 稿 → 第 3 稿" in rendered
        assert "&lt;script&gt;alert(&quot;交接&quot;)&lt;/script&gt;&amp;" in rendered
        assert "<script>" not in rendered and "长中文批注" * 130 in rendered

    with TestClient(app) as client:
        assert workflow(client, third) == view
        assert client.get(report["json"]).json() == payload
        assert client.get(report["html"]).text == rendered
        api_post(client, path3 + "/alignment", {"old_id": second, "decision": "full"})
        forced = workflow(client, third)
        assert forced["counts"] == {"pending": 0, "confirmed": 0, "carried": 0, "recheck": 24, "awaiting_reply": 1}
        assert client.get(report["json"]).json() == payload
    with sqlite3.connect(Path(root, "app.sqlite3")) as db:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert db.execute("SELECT count(*) FROM handoff_issue_events").fetchone() == (4,)
        assert db.execute("SELECT count(*) FROM comparison_events").fetchone() == (8,)
        assert db.execute("SELECT count(*) FROM handoff_link_events").fetchone() == (2,)
        assert db.execute("SELECT count(*) FROM handoff_reports").fetchone() == (1,)
        assert db.execute("SELECT count(*) FROM handoff_scope_records").fetchone() == (5,)
        assert db.execute("SELECT count(*) FROM handoff_scope_records WHERE scope LIKE '%association%'").fetchone() == (2,)
