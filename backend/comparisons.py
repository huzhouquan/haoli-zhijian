import json
from threading import Lock
import time
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from backend.api import Edges, revision_row, store
from backend.engine.difference import ComparisonUnsafe, compare, tile_path
from backend.review_guard import issue_floor, require_current


router = APIRouter(prefix="/api")
BUILD_LOCK = Lock()
SEGMENT_SIZE = 256
GRID_SIZE = 512
EVIDENCE_SECONDS = 30


class Alignment(BaseModel):
    old_id: str
    decision: Literal["aligned", "full", "shifted"]


class PanelFrame(BaseModel):
    revision_id: str
    level: int = Field(ge=0, le=31)
    zoom: float = Field(ge=0.99, le=8, allow_inf_nan=False)
    bounds: Edges
    tiles: list[tuple[int, int]] = Field(max_length=256)


class ViewEvidence(BaseModel):
    session: UUID
    generation: int = Field(ge=1, le=2 ** 53 - 1)
    version: str
    old_id: str
    mode: Literal["split", "wipe"]
    item: str | None = None
    col: int = Field(default=0, ge=0)
    row: int = Field(default=0, ge=0)
    left: PanelFrame | None = None
    right: PanelFrame | None = None


class ComparedAction(BaseModel):
    session: UUID
    generation: int = Field(ge=1)
    version: str
    old_id: str
    item: str
    col: int = Field(ge=0)
    row: int = Field(ge=0)
    action: Literal["confirm", "undo"] = "confirm"
    evidence_id: str | None = None
    expected_event: int | None = Field(default=None, ge=1)


def pair(db, new_id):
    new = revision_row(db, new_id)
    row = db.execute("SELECT * FROM revisions WHERE album_id=? AND number=?",
                     (new["album_id"], new["number"] - 1)).fetchone()
    if not row:
        raise HTTPException(404, "此稿次没有上一稿")
    return dict(row), new


def result(db, old, new):
    stored = db.execute("SELECT * FROM comparisons WHERE new_id=?", (new["id"],)).fetchone()
    if not stored:
        return {"old_id": old["id"], "new_id": new["id"], "state": "unverified", "items": [],
                "reason": "请先比对两稿中未改动的固定标记，并声明是否同坐标", "changed_tiles": [], "version": None,
                "confirmed": []}
    confirmed = db.execute(
        """SELECT id,item,col,row FROM comparison_events e WHERE new_id=? AND version=? AND action='confirm'
           AND id=(SELECT max(id) FROM comparison_events
                   WHERE new_id=e.new_id AND version=e.version AND item=e.item AND col=e.col AND row=e.row)
           AND id>coalesce((SELECT max(compare_floor) FROM handoff_issue_events h WHERE h.revision_id=e.new_id
               AND h.col=e.col/2 AND h.row=e.row/2 AND h.action IN ('return','reply','reopen')),0)""",
        (new["id"], stored["version"]),
    ).fetchall()
    payload = dict(stored)
    return {**payload, "items": json.loads(stored["items"]), "changed_tiles": json.loads(stored["changed_tiles"]),
            "confirmed": [dict(row) for row in confirmed]}


def tile_box(col, row, size, revision):
    return [col * size, row * size, min((col + 1) * size, revision["width"]), min((row + 1) * size, revision["height"])]


def overlaps(a, b):
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def item(kind, title, bounds, pixels=None):
    return {"id": f"{kind}-{'-'.join(str(p) for p in bounds)}", "kind": kind,
            "title": title, "bounds": bounds, "pixels": pixels}


def full_items(new):
    return [item("full", "全量复核区域", tile_box(col, row, 1024, new))
            for row in range((new["height"] + 1023) // 1024)
            for col in range((new["width"] + 1023) // 1024)]


def localized_items(db, old, new, differences):
    pixels = [item("pixel", "像素变化", entry["bounds"], entry["pixels"]) for entry in differences["groups"]]
    for index, entry in enumerate(pixels):
        entry["id"] += f"-{index}"
    dirty = {tuple(coord) for coord in differences["tiles"]}
    max_col = (new["width"] - 1) // 512
    max_row = (new["height"] - 1) // 512
    neighbors = {(x, y) for col, row in dirty
                 for x in range(max(0, col - 1), min(max_col, col + 1) + 1)
                 for y in range(max(0, row - 1), min(max_row, row + 1) + 1)} - dirty
    reminders = [item("neighbor", "邻域提醒", tile_box(col, row, 512, new))
                 for col, row in sorted(neighbors, key=lambda p: (p[1], p[0]))]
    links = db.execute(
        """SELECT s.x0,s.y0,s.x1,s.y1,t.x0,t.y0,t.x1,t.y1 FROM region_links l
           JOIN regions s ON s.id=l.source_id JOIN regions t ON t.id=l.target_id
           WHERE s.revision_id=? AND t.revision_id=?""",
        (old["id"], old["id"]),
    ).fetchall()
    associated = {tuple(link[4:]) for link in links if any(overlaps(link[:4], entry["bounds"]) for entry in pixels)}
    reminders.extend(item("association", "关联提醒", list(bounds)) for bounds in sorted(associated))
    return pixels + reminders


@router.get("/comparisons/{new_id}")
def get_comparison(new_id: str, request: Request):
    with store(request).connection() as db:
        old, new = pair(db, new_id)
        return result(db, old, new)


@router.post("/comparisons/{new_id}/alignment")
def align(new_id: str, body: Alignment, request: Request):
    from backend.handoff import project, save_scope

    storage = store(request)
    with storage.connection() as db:
        old, new = pair(db, new_id)
        require_current(db, new)
        if body.old_id != old["id"]:
            raise HTTPException(409, "参与对照的旧稿已变化")
        expected = db.execute("SELECT version,state FROM comparisons WHERE new_id=?", (new_id,)).fetchone()
        if expected and expected["state"] == "full" and body.decision == "aligned":
            raise HTTPException(409, "此稿已进入全量重审，请直接完成全量复核")
        def originals(revision):
            return [dict(row) for row in db.execute(
                "SELECT * FROM tiles WHERE revision_id=? AND level=? ORDER BY row,col",
                (revision["id"], revision["max_level"]),
            )]
        old_rows, new_rows = originals(old), originals(new)
    reason = "对齐不明确，已转为全量重审" if body.decision == "full" else "已报告整体偏移，转为全量重审"
    differences = None
    if body.decision == "aligned":
        if not BUILD_LOCK.acquire(blocking=False):
            raise HTTPException(409, "另一组对照正在计算，请稍后重试")
        try:
            differences = compare(storage.revisions, old, new, old_rows, new_rows)
            if differences["shift"]:
                reason = "检测到疑似整体偏移，转为全量重审"
            else:
                reason = "已声明同坐标，按原图像素核对"
                if not differences["exact"]:
                    reason += "；变化点过密，按相邻变化格提供定位"
        except ComparisonUnsafe as unsafe:
            reason = str(unsafe)
        except (ImportError, OSError):
            raise HTTPException(503, "图像比较依赖不可用，请检查服务状态") from None
        finally:
            BUILD_LOCK.release()

    aligned = differences is not None and not differences["shift"]
    state = "aligned" if aligned else "full"
    tiles = differences["tiles"] if differences else []
    with storage.connection(write=True) as db:
        require_current(db, new)
        items = localized_items(db, old, new, differences) if aligned else full_items(new)
        old_result = db.execute("SELECT version,state,reason,items,changed_tiles FROM comparisons WHERE new_id=?",
                                (new_id,)).fetchone()
        listed, raw = json.dumps(items, ensure_ascii=False), json.dumps(tiles)
        if not old_result or tuple(old_result)[1:] != (state, reason, listed, raw):
            if (old_result["version"] if old_result else None) != (expected["version"] if expected else None):
                raise HTTPException(409, "对照方案已更新，请刷新后重试")
            version = uuid4().hex
            db.execute("""INSERT INTO comparisons VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT(new_id) DO UPDATE SET state=excluded.state, reason=excluded.reason,
                       version=excluded.version, rule_version=excluded.rule_version,
                       changed_tiles=excluded.changed_tiles, items=excluded.items""",
                       (new_id, old["id"], state, reason, version, new["rule_version"], raw, listed))
            db.execute("""INSERT INTO comparison_analyses(version,new_id,state,rule_version,reason,changed_tiles,items)
                          VALUES (?,?,?,?,?,?,?)""", (version, new_id, state, new["rule_version"], reason, raw, listed))
            db.execute("DELETE FROM comparison_views WHERE new_id=?", (new_id,))
            save_scope(db, project(db, new, storage))
        return result(db, old, new)


def item_bounds(items, item_id, revision):
    if item_id.startswith("grid-"):
        parts = item_id.split("-")
        if len(parts) == 3 and all(part.isascii() and part.isdecimal() and len(part) <= 10 for part in parts[1:]):
            col, row = map(int, parts[1:])
            if item_id == f"grid-{col}-{row}" and col * GRID_SIZE < revision["width"] and row * GRID_SIZE < revision["height"]:
                return tile_box(col, row, GRID_SIZE, revision)
        return None
    return items.get(item_id)


def intersect(a, b):
    part = [max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])]
    return part if part[0] < part[2] and part[1] < part[3] else None


def segment_bounds(items, item_id, col, row, revision):
    bounds = item_bounds(items, item_id, revision)
    return intersect(bounds, tile_box(col, row, SEGMENT_SIZE, revision)) if bounds else None


def selected_segment(db, new_id, version, old_id, item_id=None, col=None, row=None):
    old, new = pair(db, new_id)
    record = db.execute("SELECT * FROM comparisons WHERE new_id=?", (new_id,)).fetchone()
    if (not record or record["version"] != version or old["id"] != old_id
            or record["rule_version"] != new["rule_version"]):
        raise HTTPException(409, "稿次、规则或对照证据版本已变化")
    if item_id is None:
        return old, new, None
    items = {entry["id"]: entry["bounds"] for entry in json.loads(record["items"])}
    part = segment_bounds(items, item_id, col, row, new)
    if not part:
        raise HTTPException(422, "分段不属于所选区域")
    return old, new, part


def check_panel(db, storage, revision, segment, frame=None):
    if frame:
        extent = frame.bounds
        if (frame.revision_id != revision["id"] or frame.level != revision["max_level"]
                or extent.x0 > segment[0] or extent.y0 > segment[1]
                or extent.x1 < segment[2] or extent.y1 < segment[3]):
            raise HTTPException(409, "两侧须在原尺寸完整显示当前分段")
    size = revision["tile_size"]
    tiles = {(x, y) for y in range(segment[1] // size, (segment[3] - 1) // size + 1)
             for x in range(segment[0] // size, (segment[2] - 1) // size + 1)}
    if frame and not tiles.issubset(frame.tiles):
        raise HTTPException(409, "当前视口仍缺少实际绘制的原图图块")
    for col, row in tiles:
        file = tile_path(storage.revisions, revision, col, row)
        if not file.is_file() or not db.execute(
            "SELECT 1 FROM tiles WHERE revision_id=? AND level=? AND col=? AND row=?",
            (revision["id"], revision["max_level"], col, row),
        ).fetchone():
            raise HTTPException(409, "两侧原图图块未就绪")


@router.post("/comparisons/{new_id}/view")
def save_view(new_id: str, body: ViewEvidence, request: Request):
    storage = store(request)
    with storage.connection(write=True) as db:
        old, new, segment = selected_segment(db, new_id, body.version, body.old_id, body.item, body.col, body.row)
        require_current(db, new)
        prior = db.execute("SELECT new_id,generation FROM comparison_views WHERE session=?", (body.session.hex,)).fetchone()
        if prior and (prior["new_id"] != new_id or prior["generation"] >= body.generation):
            raise HTTPException(409, "视口代次已过期")
        evidence_id = None
        if segment:
            if body.mode != "split" or not body.left or not body.right:
                raise HTTPException(409, "请在并排模式完整对照两侧原图")
            check_panel(db, storage, old, segment, body.left)
            check_panel(db, storage, new, segment, body.right)
            evidence_id = uuid4().hex
        now = time.time()
        db.execute("DELETE FROM comparison_views WHERE expires_at<?", (now - 3600,))
        event_floor = db.execute("SELECT coalesce(max(id),0) FROM comparison_events WHERE new_id=?", (new_id,)).fetchone()[0]
        db.execute("""INSERT INTO comparison_views(session,new_id,generation,version,evidence_id,item,col,row,expires_at,event_floor)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                      ON CONFLICT(session) DO UPDATE SET generation=excluded.generation, version=excluded.version,
                      evidence_id=excluded.evidence_id, item=excluded.item, col=excluded.col,
                      row=excluded.row, expires_at=excluded.expires_at, event_floor=excluded.event_floor""",
                   (body.session.hex, new_id, body.generation, body.version, evidence_id,
                    body.item, body.col, body.row, now + EVIDENCE_SECONDS, event_floor))
        return {"evidence_id": evidence_id}


@router.post("/comparisons/{new_id}/events")
def compared_event(new_id: str, body: ComparedAction, request: Request):
    storage = store(request)
    with storage.connection(write=True) as db:
        old, new, segment = selected_segment(db, new_id, body.version, body.old_id, body.item, body.col, body.row)
        require_current(db, new)
        if body.action == "confirm":
            view = db.execute("SELECT * FROM comparison_views WHERE session=?", (body.session.hex,)).fetchone()
            if not (body.evidence_id and view and view["expires_at"] >= time.time()
                    and (view["new_id"], view["generation"], view["version"], view["item"], view["col"], view["row"], view["evidence_id"])
                    == (new_id, body.generation, body.version, body.item, body.col, body.row, body.evidence_id)):
                raise HTTPException(409, "确认依据已过期，请重新核对当前视口")
            if db.execute("""SELECT 1 FROM comparison_events WHERE new_id=? AND version=? AND action='undo' AND id>?""",
                          (new_id, body.version, view["event_floor"])).fetchone():
                raise HTTPException(409, "确认依据早于撤销记录，请重新核对当前视口")
            check_panel(db, storage, old, segment)
            check_panel(db, storage, new, segment)
        keys = (new_id, body.version, body.item, body.col, body.row)
        latest = db.execute("""SELECT id,action,evidence_id FROM comparison_events WHERE new_id=? AND version=? AND item=?
                             AND col=? AND row=? ORDER BY id DESC LIMIT 1""", keys).fetchone()
        was_confirmed = bool(latest and latest["action"] == "confirm")
        if body.action == "undo" and was_confirmed:
            matches = (body.expected_event == latest["id"] if body.expected_event is not None else
                       body.evidence_id is not None and body.evidence_id == latest["evidence_id"])
            if not matches:
                raise HTTPException(409, "确认记录已更新，请刷新后再撤销")
        refresh = was_confirmed and latest["id"] <= issue_floor(db, new_id, segment[0] // GRID_SIZE, segment[1] // GRID_SIZE, True)
        if body.action == "confirm" and (not was_confirmed or refresh) and db.execute(
            "SELECT 1 FROM comparison_events WHERE evidence_id=?", (body.evidence_id,),
        ).fetchone():
            raise HTTPException(409, "此证据已使用，请重新核对")
        if was_confirmed != (body.action == "confirm") or (body.action == "confirm" and refresh):
            db.execute("INSERT INTO comparison_events(new_id,version,item,col,row,action,evidence_id) VALUES (?,?,?,?,?,?,?)",
                       (*keys, body.action, body.evidence_id if body.action == "confirm" else None))
        return result(db, old, new)
