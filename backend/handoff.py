from collections import Counter, defaultdict
from datetime import datetime, timezone
import json
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from backend.api import revision_row, store
from backend.comparisons import GRID_SIZE, intersect, segment_bounds, tile_box
from backend.engine.difference import tile_path
from backend.review_guard import require_current


router = APIRouter(prefix="/api")
STATES = {"pending": "待校", "confirmed": "已确认", "carried": "沿用上版", "recheck": "需重审", "awaiting_reply": "待答复"}
ACTION_STATES = {"return": "waiting", "reply": "answered", "close": "closed", "reopen": "waiting"}
ALLOWED_ACTIONS = {"waiting": {"reply"}, "answered": {"close", "reopen"}, "closed": {"reopen"}}
WORKFLOW_RULE = 1
SCOPE_REASONS = {"changed", "neighbor", "association", "full", "no_comparison", "missing_digest"}


class GridPoint(BaseModel):
    col: int = Field(ge=0)
    row: int = Field(ge=0)


class IssueAction(GridPoint):
    request_id: UUID
    action: Literal["return", "reply", "close", "reopen"]
    issue_id: str | None = None
    expected_event: int | None = None
    body: str = Field(default="", max_length=4000)


class BoxLink(BaseModel):
    source: tuple[int, int, int, int]
    target: tuple[int, int, int, int]


def utc():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def grid_points(bounds):
    x0, y0, x1, y1 = bounds
    return [(col, row) for row in range(y0 // GRID_SIZE, (y1 - 1) // GRID_SIZE + 1)
            for col in range(x0 // GRID_SIZE, (x1 - 1) // GRID_SIZE + 1)]


def change_scope(dirty, grid, links):
    reasons = defaultdict(list)
    for col, row in sorted(dirty, key=lambda point: point[::-1]):
        origin = [col, row]
        if (col, row) in grid:
            reasons[col, row].append({"code": "changed", "origin": origin})
        for y in range(row - 1, row + 2):
            for x in range(col - 1, col + 2):
                if (x, y) in grid and (x, y) not in dirty:
                    reasons[x, y].append({"code": "neighbor", "origin": origin})
    for link in links.values():
        directions = [(link["source"], link["target"])]
        if link["bidirectional"]:
            directions.append((link["target"], link["source"]))
        for source, target in directions:
            causes = sorted(set(grid_points(source)) & dirty)
            if causes:
                for point in grid_points(target):
                    if point in grid:
                        reasons[point].append({"code": "association", "link_id": link["link_id"],
                                               "origins": causes, "source": source, "target": target})
    return reasons


def subtract(bounds, cover):
    common = intersect(bounds, cover)
    if not common:
        return [bounds]
    a, b, c, d = bounds
    x0, y0, x1, y1 = common
    return [part for part in ([a, b, c, y0], [a, y1, c, d], [a, y0, x0, y1], [x1, y0, c, y1])
            if part[0] < part[2] and part[1] < part[3]]


def confirmation(bounds, events, floor):
    """Determine whole-cell coverage by the last decision on each original pixel."""
    undecided = [bounds]
    evidence = []
    for event in reversed(events):
        if event["id"] <= floor:
            break
        if not any(intersect(part, event["bounds"]) for part in undecided):
            continue
        if event["action"] == "undo":
            return []
        evidence.append(event)
        undecided = [remainder for part in undecided for remainder in subtract(part, event["bounds"])]
        if not undecided:
            return list(reversed(evidence))
    return []


def analysis_history(db, revision):
    return [{**dict(row), "changed_tiles": json.loads(row["changed_tiles"]), "items": json.loads(row["items"])}
            for row in db.execute("SELECT * FROM comparison_analyses WHERE new_id=? ORDER BY rowid", (revision["id"],))]


def manual_events(db, revision, analyses):
    if revision["number"] == 1:
        rows = db.execute(
            """SELECT e.*,r.x0,r.y0,r.x1,r.y1 FROM review_events e JOIN regions r ON r.id=e.region_id
               WHERE r.revision_id=? ORDER BY e.id""", (revision["id"],))
        events = []
        for row in rows:
            bounds = intersect([row["x0"], row["y0"], row["x1"], row["y1"]],
                               tile_box(row["col"], row["row"], GRID_SIZE, revision))
            if bounds:
                events.append({"id": row["id"], "action": row["action"], "bounds": bounds, "table": "review_events",
                               "rule_version": row["rule_version"], "created_at": row["created_at"],
                               "region_id": row["region_id"]})
        return events
    by_version = {analysis["version"]: (analysis["rule_version"],
                  {item["id"]: item["bounds"] for item in analysis["items"]}) for analysis in analyses}
    events = []
    for row in db.execute("SELECT * FROM comparison_events WHERE new_id=? ORDER BY id", (revision["id"],)):
        rule, items = by_version.get(row["version"], (None, {}))
        bounds = segment_bounds(items, row["item"], row["col"], row["row"], revision) if rule else None
        events.append({**dict(row), "bounds": bounds, "rule_version": rule, "table": "comparison_events"})
    return events


def issue_snapshot(history):
    latest = {}
    for event in history:
        event = {**event, "state": ACTION_STATES[event["action"]]}
        prior = latest.get(event["issue_id"])
        latest[event["issue_id"]] = {**event, "events": [*(prior["events"] if prior else []), event]}
    return list(latest.values())


def coordinates_match(a, b):
    fields = ("width", "height", "coordinates", "pixel_format", "tile_size", "hash_algorithm", "rule_version")
    return all(a[field] == b[field] for field in fields)


def cell_decision(coord, revision, previous, eligible, reasons, evidence, issues):
    opened = [issue for issue in issues if issue["state"] != "closed"]
    if any(issue["state"] == "waiting" for issue in opened):
        state = "awaiting_reply"
    elif opened:
        state = "recheck"
    elif evidence:
        state = "confirmed"
    elif reasons:
        state = "recheck"
    elif eligible and previous and previous["state"] in {"confirmed", "carried"}:
        state = "carried"
    else:
        state = "pending"
    origin = None
    if state == "confirmed":
        origin = {"revision_id": revision["id"], "number": revision["number"], "events": evidence}
    elif state == "carried":
        origin = previous["origin"]
    return {"id": f"grid-{coord[0]}-{coord[1]}", "col": coord[0], "row": coord[1], "state": state,
            "reasons": reasons, "origin": origin, "manual": evidence,
            "carried_from": previous["revision_id"] if state == "carried" else None,
            "carry_chain": [*previous["carry_chain"], revision["number"]] if state == "carried" else
            [revision["number"]] if state == "confirmed" else [],
            "revision_id": revision["id"], "issue_ids": [issue["issue_id"] for issue in issues]}


def project(db, target, storage):
    revisions = [dict(row) for row in db.execute(
        "SELECT * FROM revisions WHERE album_id=? AND number<=? ORDER BY number",
        (target["album_id"], target["number"]))]
    comparison_rows = {row["new_id"]: dict(row) for row in db.execute(
        "SELECT c.* FROM comparisons c JOIN revisions r ON r.id=c.new_id WHERE r.album_id=? AND r.number<=?",
        (target["album_id"], target["number"]))}
    issues_by_rev, links_by_rev = (defaultdict(list), defaultdict(list))
    for table, bucket in (("handoff_issue_events", issues_by_rev), ("handoff_link_events", links_by_rev)):
        for row in db.execute(f"""SELECT e.*,r.number AS revision_number FROM {table} e
                                JOIN revisions r ON r.id=e.revision_id WHERE r.album_id=? AND r.number<=? ORDER BY e.id""",
                              (target["album_id"], target["number"])):
            bucket[row["revision_id"]].append(dict(row))

    previous_grid, previous_hashes, previous = {}, {}, None
    active_links, link_history, history = {}, [], []
    totals, audit = {}, []
    for revision in revisions:
        revision_id = revision["id"]
        history.extend(issues_by_rev[revision_id])
        issues = issue_snapshot(history)
        floors = defaultdict(int)
        issues_by_coord = defaultdict(list)
        for issue in issues:
            issues_by_coord[issue["col"], issue["row"]].append(issue)
        for event in issues_by_rev[revision_id]:
            if event["action"] != "close":
                floors[event["col"], event["row"]] = max(event["first_floor" if revision["number"] == 1 else "compare_floor"],
                                                          floors[event["col"], event["row"]])
        scope_links = dict(active_links)
        for event in links_by_rev[revision_id]:
            link = {**event, "bidirectional": True, "source": json.loads(event["source"]), "target": json.loads(event["target"])}
            link_history.append(link)
            if event["action"] == "add":
                active_links[event["link_id"]] = link
                scope_links[event["link_id"]] = link
            else:
                active_links.pop(event["link_id"], None)

        comparison = comparison_rows.get(revision_id)
        analyses = analysis_history(db, revision)
        aligned = bool(previous and comparison and comparison["state"] == "aligned"
                       and comparison["old_id"] == previous["id"] and comparison["rule_version"] == revision["rule_version"]
                       and coordinates_match(previous, revision))
        grid = grid_points([0, 0, revision["width"], revision["height"]])
        hashes = {(row["col"], row["row"]): row["pixel_sha256"] for row in db.execute(
            "SELECT col,row,pixel_sha256 FROM tiles WHERE revision_id=? AND level=?",
            (revision_id, revision["max_level"]))}
        dirty = set(map(tuple, json.loads(comparison["changed_tiles"]))) if aligned else set()
        links = scope_links
        if previous and aligned:
            for row in db.execute(
                """SELECT s.id,s.x0,s.y0,s.x1,s.y1,t.id,t.x0,t.y0,t.x1,t.y1 FROM region_links l
                   JOIN regions s ON s.id=l.source_id JOIN regions t ON t.id=l.target_id
                   WHERE s.revision_id=? AND t.revision_id=?""", (previous["id"], previous["id"])):
                key = f"legacy-{row[0]}-{row[5]}"
                links[key] = {"link_id": key, "source": list(row[1:5]), "target": list(row[6:10]), "bidirectional": False}
        scope = change_scope(dirty, set(grid), links)
        events = manual_events(db, revision, analyses)
        valid_events = defaultdict(list)
        for event in events:
            if (event["bounds"] and event["rule_version"] == revision["rule_version"]
                    and (revision["number"] == 1 or comparison and event["version"] == comparison["version"])):
                for point in grid_points(event["bounds"]):
                    valid_events[point].append(event)

        cells = {}
        for point in grid:
            bounds = tile_box(*point, GRID_SIZE, revision)
            reasons = scope[point]
            eligible = (aligned and bool(hashes.get(point)) and hashes[point] == previous_hashes.get(point)
                        and all(tile_path(storage.revisions, draft, *point).is_file() for draft in (previous, revision)))
            if previous and not aligned:
                reasons.append({"code": "full" if comparison else "no_comparison",
                                "detail": comparison["reason"] if comparison else "尚未建立有效的上一稿对照"})
            elif aligned and not eligible and point not in dirty:
                reasons.append({"code": "missing_digest", "detail": "原图格摘要缺失或与对照范围不符"})
            elif aligned and not reasons and previous_grid[point]["state"] not in {"confirmed", "carried"}:
                reasons.append({"code": "prior_unreviewed", "detail": "上一稿没有可沿用的完整确认"})
            if any(event["action"] == "undo" for event in valid_events[point]):
                reasons.append({"code": "undo"})
            for issue in issues_by_coord[point]:
                if issue["state"] != "closed":
                    reasons.append({"code": "issue", "issue_id": issue["issue_id"]})
            evidence = confirmation(bounds, valid_events[point], floors[point])
            cells[point] = {**cell_decision(point, revision, previous_grid.get(point), eligible, reasons, evidence,
                                           issues_by_coord[point]), "bounds": bounds}
        counts = Counter(cell["state"] for cell in cells.values())
        totals = {state: counts[state] for state in STATES}
        previous_grid, previous_hashes, previous = cells, hashes, revision
        audit.append({"revision_id": revision_id, "analyses": analyses, "review_events": events})

    return {"revision": target, "versions": revisions, "cells": list(cells.values()), "counts": totals,
            "issues": issues, "links": list(active_links.values()), "link_history": link_history,
            "audit": audit, "changed_tiles": sorted(dirty), "state": comparison["state"] if comparison else "unverified",
            "active": not db.execute("SELECT 1 FROM revisions WHERE album_id=? AND number>?",
                                     (target["album_id"], target["number"])).fetchone(),
            "workflow_rule": WORKFLOW_RULE}


@router.get("/revisions/{revision_id}/handoff")
def get_handoff(revision_id: str, request: Request):
    storage = store(request)
    with storage.connection() as db:
        db.execute("BEGIN")
        return workbench(project(db, revision_row(db, revision_id), storage))


def workbench(view):
    return {key: value for key, value in view.items() if key != "audit"}


def save_scope(db, view):
    revision_id = view["revision"]["id"]
    comparison = db.execute("SELECT version FROM comparisons WHERE new_id=?", (revision_id,)).fetchone()
    version = comparison["version"] if comparison else None
    cells = [{"cell": cell["id"], "bounds": cell["bounds"],
              "reasons": [reason for reason in cell["reasons"] if reason["code"] in SCOPE_REASONS]}
             for cell in view["cells"]]
    scope = json.dumps({"cells": [cell for cell in cells if cell["reasons"]], "links": view["links"]},
                       ensure_ascii=False, separators=(",", ":"))
    latest = db.execute("""SELECT comparison_version,workflow_rule,scope FROM handoff_scope_records
                           WHERE revision_id=? ORDER BY id DESC LIMIT 1""", (revision_id,)).fetchone()
    if latest is None or tuple(latest) != (version, WORKFLOW_RULE, scope):
        db.execute("INSERT INTO handoff_scope_records(revision_id,comparison_version,workflow_rule,scope) VALUES (?,?,?,?)",
                   (revision_id, version, WORKFLOW_RULE, scope))


@router.post("/revisions/{revision_id}/handoff/issues")
def change_issue(revision_id: str, body: IssueAction, request: Request):
    storage = store(request)
    with storage.connection(write=True) as db:
        revision = revision_row(db, revision_id)
        require_current(db, revision)
        if body.col * GRID_SIZE >= revision["width"] or body.row * GRID_SIZE >= revision["height"]:
            raise HTTPException(422, "问题坐标须在原图范围内")
        saved = db.execute("SELECT * FROM handoff_issue_events WHERE request_id=?", (body.request_id.hex,)).fetchone()
        if saved:
            if (saved["revision_id"], saved["col"], saved["row"], saved["action"], saved["body"]) != (
                    revision_id, body.col, body.row, body.action, body.body.strip()) or (
                    body.action != "return" and body.issue_id != saved["issue_id"]):
                raise HTTPException(409, "该请求编号已用于另一项操作")
            return workbench(project(db, revision, storage))
        view = project(db, revision, storage)
        issue = next((item for item in view["issues"] if item["issue_id"] == body.issue_id), None)
        if body.action == "return":
            if body.issue_id or body.expected_event is not None:
                raise HTTPException(422, "退回操作须新建问题")
            issue_id = uuid4().hex
        else:
            if (not issue or (issue["col"], issue["row"]) != (body.col, body.row)
                    or issue["id"] != body.expected_event or body.action not in ALLOWED_ACTIONS[issue["state"]]):
                raise HTTPException(409, "问题状态已变化，请刷新后重试")
            issue_id = issue["issue_id"]
        if body.action in {"return", "reply", "reopen"} and not body.body.strip():
            raise HTTPException(422, "请填写处理说明")
        if body.action == "close":
            cell = next(cell for cell in view["cells"] if (cell["col"], cell["row"]) == (body.col, body.row))
            if not cell["manual"]:
                raise HTTPException(409, "请先按原尺寸重新确认整个校对格")
        floors = [db.execute(f"SELECT coalesce(max(id),0) FROM {table}").fetchone()[0]
                  for table in ("review_events", "comparison_events")]
        db.execute("""INSERT INTO handoff_issue_events(request_id,issue_id,revision_id,col,row,action,body,first_floor,compare_floor)
                      VALUES (?,?,?,?,?,?,?,?,?)""",
                   (body.request_id.hex, issue_id, revision_id, body.col, body.row, body.action, body.body.strip(), *floors))
        if body.action != "close":
            db.execute("UPDATE comparison_views SET evidence_id=NULL WHERE new_id=?", (revision_id,))
        return workbench(project(db, revision, storage))


@router.post("/revisions/{revision_id}/handoff/links")
def add_link(revision_id: str, body: BoxLink, request: Request):
    storage = store(request)
    with storage.connection(write=True) as db:
        revision = revision_row(db, revision_id)
        require_current(db, revision)
        for x0, y0, x1, y1 in (body.source, body.target):
            if not (0 <= x0 < x1 <= revision["width"] and 0 <= y0 < y1 <= revision["height"]):
                raise HTTPException(422, "关联框须在原图范围内")
        if intersect(body.source, body.target):
            raise HTTPException(422, "请选择两个互不重叠的关联区域")
        source, target = sorted((body.source, body.target))
        view = project(db, revision, storage)
        if not any((link["source"], link["target"]) == (list(source), list(target)) for link in view["links"]):
            db.execute("INSERT INTO handoff_link_events(link_id,revision_id,action,source,target) VALUES (?,?,'add',?,?)",
                       (uuid4().hex, revision_id, json.dumps(source), json.dumps(target)))
            view = project(db, revision, storage)
            save_scope(db, view)
        return workbench(view)


@router.delete("/revisions/{revision_id}/handoff/links/{link_id}")
def remove_link(revision_id: str, link_id: str, request: Request):
    storage = store(request)
    with storage.connection(write=True) as db:
        revision = revision_row(db, revision_id)
        require_current(db, revision)
        view = project(db, revision, storage)
        link = next((item for item in view["links"] if item["link_id"] == link_id), None)
        if link:
            db.execute("INSERT INTO handoff_link_events(link_id,revision_id,action,source,target) VALUES (?,?,'remove',?,?)",
                       (link_id, revision_id, json.dumps(link["source"]), json.dumps(link["target"])))
            view = project(db, revision, storage)
            save_scope(db, view)
        return workbench(view)
