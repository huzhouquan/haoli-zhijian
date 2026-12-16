import json
import shutil
import sqlite3
from typing import Literal
from uuid import uuid4

import anyio
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from starlette.requests import ClientDisconnect

from backend.engine.png import DISK_MARGIN, TILE_SIZE
from backend.imports import ACTIVE, MAX_UPLOAD
from backend.review_guard import require_current


api = APIRouter(prefix="/api")


class Name(BaseModel):
    name: str = Field(min_length=1, max_length=160)


class Upload(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    size: int = Field(gt=0, le=MAX_UPLOAD)
    base_revision_id: str | None = None


class Box(BaseModel):
    x0: int = Field(ge=0)
    y0: int = Field(ge=0)
    x1: int = Field(gt=0)
    y1: int = Field(gt=0)


class Edges(BaseModel):
    x0: float = Field(allow_inf_nan=False)
    y0: float = Field(allow_inf_nan=False)
    x1: float = Field(allow_inf_nan=False)
    y1: float = Field(allow_inf_nan=False)


class Location(BaseModel):
    revision_id: str
    region_id: str | None = None
    x: float = Field(allow_inf_nan=False)
    y: float = Field(allow_inf_nan=False)
    zoom: float = Field(gt=0, le=8, allow_inf_nan=False)


class Annotation(BaseModel):
    body: str = Field(max_length=4000)


class ReviewAction(BaseModel):
    action: Literal["confirm", "undo"]
    col: int = Field(ge=0)
    row: int = Field(ge=0)
    view: Edges | None = None
    zoom: float | None = Field(default=None, ge=0.99, le=8, allow_inf_nan=False)
    level: int | None = None
    expected_event: int | None = Field(default=None, ge=0)


def store(request):
    return request.app.state.storage


def required(db, query, args, message):
    row = db.execute(query, args).fetchone()
    if not row:
        raise HTTPException(404, message)
    return dict(row)


def album_row(db, album_id):
    return required(db, "SELECT * FROM albums WHERE id=?", (album_id,), "图册不存在")


def revision_row(db, revision_id):
    return required(db, "SELECT * FROM revisions WHERE id=?", (revision_id,), "稿次不存在")


def job_row(db, job_id):
    job = required(db, "SELECT * FROM jobs WHERE id=?", (job_id,), "导入作业不存在")
    job["metrics"] = json.loads(job["metrics"]) if job["metrics"] else None
    return job


def name_value(body):
    name = body.name.strip()
    if not name:
        raise HTTPException(422, "请输入图册名称")
    return name


def album_summary(db, album):
    album_id = album["id"]
    revision = db.execute("SELECT * FROM revisions WHERE album_id=? ORDER BY number DESC LIMIT 1", (album_id,)).fetchone()
    job = db.execute("SELECT id FROM jobs WHERE album_id=? ORDER BY rowid DESC LIMIT 1", (album_id,)).fetchone()
    location = db.execute("SELECT * FROM locations WHERE album_id=?", (album_id,)).fetchone()
    pending = 0
    if revision:
        for region in list_regions(db, revision["id"]):
            pending += region["state"] != "confirmed"
    revisions = db.execute("SELECT * FROM revisions WHERE album_id=? ORDER BY number", (album_id,)).fetchall()
    return {**album, "revision": dict(revision) if revision else None, "revisions": [dict(row) for row in revisions],
            "job": job_row(db, job["id"]) if job else None,
            "location": dict(location) if location else None, "pending_regions": pending}


@api.get("/albums")
def albums(request: Request):
    with store(request).connection() as db:
        return [album_summary(db, dict(row)) for row in db.execute("SELECT * FROM albums ORDER BY rowid DESC")]


@api.post("/albums", status_code=201)
def create_album(body: Name, request: Request):
    album_id = uuid4().hex
    with store(request).connection(write=True) as db:
        db.execute("INSERT INTO albums(id, name) VALUES (?, ?)", (album_id, name_value(body)))
        return album_summary(db, album_row(db, album_id))


@api.get("/albums/{album_id}")
def get_album(album_id: str, request: Request):
    with store(request).connection() as db:
        return album_summary(db, album_row(db, album_id))


@api.patch("/albums/{album_id}")
def rename_album(album_id: str, body: Name, request: Request):
    with store(request).connection(write=True) as db:
        album_row(db, album_id)
        db.execute("UPDATE albums SET name=? WHERE id=?", (name_value(body), album_id))
        return album_summary(db, album_row(db, album_id))


@api.post("/albums/{album_id}/imports", status_code=201)
def create_job(album_id: str, body: Upload, request: Request):
    if not request.app.state.health.capabilities.vips_png.available:
        raise HTTPException(503, "PNG 图像处理不可用，请检查服务状态")
    storage = store(request)
    filename = body.filename.replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not filename:
        raise HTTPException(422, "图稿文件名无效")
    with storage.connection(write=True) as db:
        album_row(db, album_id)
        revision = db.execute("SELECT id FROM revisions WHERE album_id=? ORDER BY number DESC LIMIT 1", (album_id,)).fetchone()
        if bool(revision) != bool(body.base_revision_id):
            raise HTTPException(409, "追加图稿时请明确选择当前最新稿作为旧稿")
        if revision and revision["id"] != body.base_revision_id:
            raise HTTPException(409, "旧稿已变更，请重新打开图册")
        if shutil.disk_usage(storage.root).free < body.size + DISK_MARGIN:
            raise HTTPException(507, "磁盘可用空间不足，无法接收图稿")
        job_id = uuid4().hex
        try:
            db.execute("""INSERT INTO jobs(id, album_id, filename, total_bytes, state, base_revision_id)
                          VALUES (?, ?, ?, ?, 'awaiting', ?)""",
                       (job_id, album_id, filename, body.size, body.base_revision_id))
        except sqlite3.IntegrityError:
            raise HTTPException(409, "此图册已有正在处理的导入作业") from None
        return job_row(db, job_id)


@api.get("/imports/{job_id}")
def get_job(job_id: str, request: Request):
    storage = store(request)
    with storage.connection() as db:
        job = job_row(db, job_id)
        return {**job, "has_source": (storage.jobs / job_id / "input.png").is_file() and job["state"] == "failed"}


def begin_upload(storage, job_id, length):
    with storage.connection(write=True) as db:
        job = job_row(db, job_id)
        if job["state"] != "awaiting":
            raise HTTPException(409, "导入作业当前无法接收文件")
        if length is not None and length != str(job["total_bytes"]):
            raise HTTPException(400, "上传字节数与选中的文件不符")
        if shutil.disk_usage(storage.root).free < job["total_bytes"] + DISK_MARGIN:
            raise HTTPException(507, "磁盘可用空间不足，无法接收图稿")
        (storage.jobs / job_id).mkdir(exist_ok=True)
        db.execute("UPDATE jobs SET state='uploading', stage='接收原稿' WHERE id=?", (job_id,))
        return job["total_bytes"]


def receive_progress(storage, job_id, received, total):
    with storage.connection(write=True) as db:
        changed = db.execute(
            "UPDATE jobs SET received_bytes=?, progress=? WHERE id=? AND state='uploading'",
            (received, received / total, job_id),
        ).rowcount
    if not changed:
        raise HTTPException(409, "导入已取消")


def finish_upload(storage, job_id, part, received, message):
    with storage.connection(write=True) as db:
        job = job_row(db, job_id)
        if job["state"] == "cancelling":
            part.unlink(missing_ok=True)
            db.execute("UPDATE jobs SET state='cancelled', stage='', error=NULL WHERE id=?", (job_id,))
        elif message:
            part.unlink(missing_ok=True)
            db.execute("UPDATE jobs SET state='failed', stage='', error=? WHERE id=?", (message, job_id))
        else:
            part.replace(part.with_name("input.png"))
            db.execute("""UPDATE jobs SET state='queued', stage='等待处理', received_bytes=?, progress=0
                          WHERE id=?""", (received, job_id))
        return job_row(db, job_id)


@api.put("/imports/{job_id}/content", status_code=202)
async def upload_content(job_id: str, request: Request):
    from starlette.concurrency import run_in_threadpool

    storage = store(request)
    total = await run_in_threadpool(begin_upload, storage, job_id, request.headers.get("content-length"))
    part = storage.jobs / job_id / "upload.part"
    received = reported = 0
    message = "上传中断，请重新选择文件"
    try:
        async with await anyio.open_file(part, "xb") as output:
            async for chunk in request.stream():
                received += len(chunk)
                if received > total:
                    raise HTTPException(400, "文件长度超过声明值")
                await output.write(chunk)
                if received - reported >= 1 << 20:
                    await run_in_threadpool(receive_progress, storage, job_id, received, total)
                    reported = received
        if received != total:
            raise HTTPException(400, "上传不完整")
        message = None
    except ClientDisconnect:
        raise HTTPException(400, message) from None
    except OSError:
        message = "接收原稿失败，请检查磁盘空间后重试"
        raise HTTPException(507, message) from None
    finally:
        with anyio.CancelScope(shield=True):
            job = await run_in_threadpool(finish_upload, storage, job_id, part, received, message)
    request.app.state.imports.wake.set()
    return job


@api.post("/imports/{job_id}/cancel")
def cancel_job(job_id: str, request: Request):
    storage = store(request)
    with storage.connection(write=True) as db:
        job = job_row(db, job_id)
        if job["state"] in ("uploading", "processing"):
            db.execute("UPDATE jobs SET state='cancelling', stage='正在取消' WHERE id=?", (job_id,))
        elif job["state"] in ("awaiting", "queued", "failed"):
            shutil.rmtree(storage.jobs / job_id, ignore_errors=True)
            db.execute("UPDATE jobs SET state='cancelled', stage='', error=NULL WHERE id=?", (job_id,))
        elif job["state"] == "ready":
            raise HTTPException(409, "图稿已保存，无法取消")
        return job_row(db, job_id)


@api.post("/imports/{job_id}/retry", status_code=202)
def retry_job(job_id: str, request: Request):
    storage = store(request)
    with storage.connection(write=True) as db:
        job = job_row(db, job_id)
        if job["state"] != "failed":
            raise HTTPException(409, "只有失败作业可以重试")
        if not (storage.jobs / job_id / "input.png").is_file():
            raise HTTPException(409, "上传未完成，请重新选择 PNG")
        head = db.execute("SELECT id FROM revisions WHERE album_id=? ORDER BY number DESC LIMIT 1", (job["album_id"],)).fetchone()
        if (head["id"] if head else None) != job["base_revision_id"]:
            raise HTTPException(409, "旧稿已变更，请重新发起导入")
        try:
            db.execute("UPDATE jobs SET state='queued', stage='等待处理', progress=0, error=NULL WHERE id=?", (job_id,))
        except sqlite3.IntegrityError:
            raise HTTPException(409, "此图册已有正在处理的导入作业") from None
        result = job_row(db, job_id)
    request.app.state.imports.wake.set()
    return result


@api.get("/revisions/{revision_id}/preview.png")
def preview(revision_id: str, request: Request):
    storage = store(request)
    with storage.connection() as db:
        revision_row(db, revision_id)
    path = storage.revisions / revision_id / "preview.png"
    if not path.is_file():
        raise HTTPException(404, "预览文件缺失")
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "private, max-age=86400"})


@api.get("/revisions/{revision_id}/tiles/{level}/{col}/{row}.png")
def tile(revision_id: str, level: int, col: int, row: int, request: Request):
    storage = store(request)
    with storage.connection() as db:
        tile_row = required(db, """SELECT pixel_sha256 FROM tiles
                                   WHERE revision_id=? AND level=? AND col=? AND row=?""",
                            (revision_id, level, col, row), "图块不存在")
    path = storage.revisions / revision_id / "image_files" / str(level) / f"{col}_{row}.png"
    if not path.is_file():
        raise HTTPException(404, "图块文件缺失")
    headers = {"Cache-Control": "private, max-age=86400", "X-Haoli-Layer": "original" if tile_row["pixel_sha256"] else "preview"}
    if tile_row["pixel_sha256"]:
        headers["X-Haoli-Pixel-SHA256"] = tile_row["pixel_sha256"]
    return FileResponse(path, media_type="image/png", headers=headers)


def region_record(db, region):
    annotation = db.execute("SELECT body, updated_at FROM annotations WHERE region_id=?", (region["id"],)).fetchone()
    states = db.execute(
        """SELECT id,col,row,action,coalesce((SELECT max(first_floor) FROM handoff_issue_events h WHERE h.revision_id=?
             AND h.col=e.col AND h.row=e.row AND h.action IN ('return','reply','reopen')),0) AS floor
           FROM review_events e WHERE region_id=? AND id=(
           SELECT max(id) FROM review_events WHERE region_id=e.region_id AND col=e.col AND row=e.row)""",
        (region["revision_id"], region["id"]),
    ).fetchall()
    latest = {(entry["col"], entry["row"]): entry for entry in states}
    confirmed = {point for point, entry in latest.items() if entry["action"] == "confirm" and entry["id"] > entry["floor"]}
    segments = [
        {"col": col, "row": row, "confirmed": (col, row) in confirmed,
         "event_id": latest[col, row]["id"] if (col, row) in latest else 0,
         "x0": max(region["x0"], col * TILE_SIZE), "y0": max(region["y0"], row * TILE_SIZE),
         "x1": min(region["x1"], (col + 1) * TILE_SIZE), "y1": min(region["y1"], (row + 1) * TILE_SIZE)}
        for row in range(region["y0"] // TILE_SIZE, (region["y1"] - 1) // TILE_SIZE + 1)
        for col in range(region["x0"] // TILE_SIZE, (region["x1"] - 1) // TILE_SIZE + 1)
    ]
    state = "confirmed" if all(segment["confirmed"] for segment in segments) else "pending"
    return {**region, "annotation": dict(annotation) if annotation else None, "segments": segments, "state": state}


def list_regions(db, revision_id):
    return [region_record(db, dict(row)) for row in db.execute("SELECT * FROM regions WHERE revision_id=? ORDER BY rowid", (revision_id,))]


@api.get("/revisions/{revision_id}/regions")
def regions(revision_id: str, request: Request):
    with store(request).connection() as db:
        revision_row(db, revision_id)
        return list_regions(db, revision_id)


@api.post("/revisions/{revision_id}/regions", status_code=201)
def create_region(revision_id: str, box: Box, request: Request):
    with store(request).connection(write=True) as db:
        revision = revision_row(db, revision_id)
        require_current(db, revision)
        if not (box.x0 < box.x1 <= revision["width"] and box.y0 < box.y1 <= revision["height"]):
            raise HTTPException(422, "区域须在原图范围内")
        coord = (revision_id, box.x0, box.y0, box.x1, box.y1)
        present = db.execute("SELECT * FROM regions WHERE revision_id=? AND x0=? AND y0=? AND x1=? AND y1=?", coord).fetchone()
        if present:
            return region_record(db, dict(present))
        number = db.execute("SELECT COUNT(*) FROM regions WHERE revision_id=?", (revision_id,)).fetchone()[0] + 1
        region_id = uuid4().hex
        db.execute("INSERT INTO regions VALUES (?, ?, ?, ?, ?, ?, ?)", (region_id, *coord, f"区域 {number}"))
        return region_record(db, required(db, "SELECT * FROM regions WHERE id=?", (region_id,), "区域不存在"))


@api.put("/regions/{region_id}/annotation")
def put_annotation(region_id: str, body: Annotation, request: Request):
    with store(request).connection(write=True) as db:
        region = required(db, "SELECT * FROM regions WHERE id=?", (region_id,), "区域不存在")
        require_current(db, revision_row(db, region["revision_id"]))
        db.execute("""INSERT INTO annotations(region_id, body) VALUES (?, ?)
                      ON CONFLICT(region_id) DO UPDATE SET body=excluded.body, updated_at=CURRENT_TIMESTAMP""",
                   (region_id, body.body))
        return region_record(db, region)


@api.post("/regions/{region_id}/events")
def review_event(region_id: str, body: ReviewAction, request: Request):
    storage = store(request)
    with storage.connection(write=True) as db:
        region = required(db, "SELECT * FROM regions WHERE id=?", (region_id,), "区域不存在")
        revision = revision_row(db, region["revision_id"])
        require_current(db, revision)
        if revision["number"] != 1:
            raise HTTPException(409, "改版稿次须在对照工作区确认")
        current = region_record(db, region)
        segment = next((item for item in current["segments"] if (item["col"], item["row"]) == (body.col, body.row)), None)
        if segment is None:
            raise HTTPException(422, "分段不属于该区域")
        if body.expected_event is not None and body.expected_event != segment["event_id"]:
            if segment["confirmed"] == (body.action == "confirm"):
                return current
            raise HTTPException(409, "确认记录已更新，请刷新后重试")
        if body.action == "confirm":
            view = body.view
            if not (view and body.zoom and body.level == revision["max_level"]
                    and view.x0 <= segment["x0"] and view.y0 <= segment["y0"]
                    and view.x1 >= segment["x1"] and view.y1 >= segment["y1"]):
                raise HTTPException(409, "请按原尺寸完整查看当前分段")
            path = storage.revisions / revision["id"] / "image_files" / str(body.level) / f"{body.col}_{body.row}.png"
            if not path.is_file():
                raise HTTPException(409, "当前分段缺少原图图块")
        if segment["confirmed"] != (body.action == "confirm"):
            db.execute("INSERT INTO review_events(region_id,col,row,action,rule_version) VALUES (?,?,?,?,?)",
                       (region_id, body.col, body.row, body.action, revision["rule_version"]))
        return region_record(db, region)


@api.put("/albums/{album_id}/location", status_code=204)
def put_location(album_id: str, body: Location, request: Request):
    with store(request).connection(write=True) as db:
        revision = revision_row(db, body.revision_id)
        if revision["album_id"] != album_id or not 0 <= body.x <= revision["width"] or not 0 <= body.y <= revision["height"]:
            raise HTTPException(422, "位置不属于当前图册")
        if body.region_id and not db.execute("SELECT 1 FROM regions WHERE id=? AND revision_id=?",
                                             (body.region_id, body.revision_id)).fetchone():
            raise HTTPException(422, "区域不属于当前稿次")
        db.execute("""INSERT INTO locations VALUES (?, ?, ?, ?, ?, ?)
                      ON CONFLICT(album_id) DO UPDATE SET revision_id=excluded.revision_id, region_id=excluded.region_id,
                      x=excluded.x, y=excluded.y, zoom=excluded.zoom""",
                   (album_id, body.revision_id, body.region_id, body.x, body.y, body.zoom))
    return Response(status_code=204)
