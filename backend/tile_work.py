import asyncio
from collections import Counter, OrderedDict
from dataclasses import dataclass, field
from itertools import zip_longest
import logging
import time
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field, StringConstraints

from backend.memory import MemoryProbe, PressureBudget


router = APIRouter(prefix="/api")
LOG = logging.getLogger(__name__)
CACHE_BYTES = 16 * 1024 ** 2
MAX_TILE_BYTES = 2 * 1024 ** 2
WORKERS = 4
MAX_QUEUE = 160
MAX_SESSIONS = 64
PREFETCH_LIMIT = 12
SESSION_SECONDS = 120
Draft = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]
Index = Annotated[int, Field(ge=0, le=65535)]
Coordinate = tuple[Index, Index, Index]


class PanePlan(BaseModel):
    revision: Draft
    visible: list[Coordinate] = Field(max_length=64)
    nearby: list[Coordinate] = Field(max_length=24)


class ViewPlan(BaseModel):
    epoch: int = Field(ge=1, le=2 ** 53 - 1)
    strategy: Literal["B", "C", "D"]
    isolated: bool = False
    left: PanePlan
    right: PanePlan


@dataclass
class Session:
    epoch: int
    lane: str
    mode: str
    touched: float
    visible: set = field(default_factory=set)
    peers: dict = field(default_factory=dict)
    ready: set = field(default_factory=set)
    counters: Counter = field(default_factory=Counter)


@dataclass
class Work:
    key: tuple
    mode: str
    future: asyncio.Future
    queued_at: float
    owners: dict = field(default_factory=dict)


@dataclass
class CachedTile:
    mode: str
    payload: tuple
    primed: set


def read_tile(storage, key):
    _, revision, level, col, row = key
    parts = (revision, level, col, row)
    with storage.connection() as db:
        row_data = db.execute("SELECT pixel_sha256 FROM tiles WHERE revision_id=? AND level=? AND col=? AND row=?",
                              parts).fetchone()
    if row_data is None:
        return None
    path = storage.revisions / revision / "image_files" / str(level) / f"{col}_{row}.png"
    try:
        with path.open("rb") as stream:
            payload = stream.read(MAX_TILE_BYTES + 1)
    except OSError:
        return None
    return (payload, row_data["pixel_sha256"]) if 0 < len(payload) <= MAX_TILE_BYTES else None


class TileWork:
    def __init__(self, storage, memory=None, read=read_tile):
        self.storage = storage
        self.read = read
        self.memory = memory or MemoryProbe()
        self.pressure = PressureBudget()
        self.sampled = {}
        self.sampled_at = float("-inf")
        self.sessions = {}
        self.waiting = OrderedDict()
        self.running = {}
        self.tasks = set()
        self.cache = OrderedDict()
        self.cache_bytes = 0
        self.mode_bytes = Counter()
        self.counters = Counter()

    def sample(self, now):
        if now - self.sampled_at >= 1:
            self.sampled = self.memory.sample()
            self.sampled_at = now
            self.pressure.update(self.sampled, now)
            if self.pressure.stage:
                for key, work in list(self.waiting.items()):
                    if work.mode == "D" and not self.visible(work):
                        self.discard(key, work)
            self.trim()
        return self.sampled

    def trim(self):
        d_limit = CACHE_BYTES // 4 if self.pressure.stage == 2 else CACHE_BYTES
        if self.mode_bytes["D"] > d_limit:
            for key, entry in list(self.cache.items()):
                if entry.mode == "D":
                    self.evict(key)
                    if self.mode_bytes["D"] <= d_limit:
                        break
        while self.cache_bytes > CACHE_BYTES:
            self.evict(next(iter(self.cache)))

    def evict(self, key):
        entry = self.cache.pop(key)
        size = len(entry.payload[0])
        self.cache_bytes -= size
        self.mode_bytes[entry.mode] -= size

    def reset(self, sid):
        session = self.sessions.pop(sid, None)
        if session:
            self.expire(sid, session)
            if session.lane != session.mode:
                for key in list(self.cache):
                    if key[0] == session.lane:
                        self.evict(key)

    def expire(self, sid, session):
        for key, work in list(self.waiting.items()):
            if sid in work.owners:
                del work.owners[sid]
                if not work.owners:
                    self.discard(key, work, session)

    def discard(self, key, work, session=None):
        del self.waiting[key]
        self.counters["cancelled"] += 1
        if session:
            session.counters["cancelled"] += 1
        elif work.owners:
            for sid in work.owners:
                if sid in self.sessions:
                    self.sessions[sid].counters["cancelled"] += 1
        work.future.set_result(None)

    @staticmethod
    def visible(work):
        return any(visible for _, visible in work.owners.values())

    def priority(self, work):
        if not self.visible(work):
            return 2
        if work.mode in ("C", "D"):
            for sid, (epoch, visible) in work.owners.items():
                session = self.sessions.get(sid)
                if visible and session and session.epoch == epoch:
                    if session.peers.get(work.key) in session.ready:
                        return 0
        return 1

    def schedule(self, session, sid, key, visible):
        if key in self.cache:
            session.ready.add(key)
            return None
        work = self.waiting.get(key) or self.running.get(key)
        if not work:
            if len(self.waiting) >= MAX_QUEUE:
                drop = next((item for item in reversed(self.waiting.values()) if not self.visible(item)), None)
                if not visible or not drop:
                    session.counters["queue_full"] += 1
                    self.counters["queue_full"] += 1
                    return None
                self.discard(drop.key, drop)
            work = Work(key, session.mode, asyncio.get_running_loop().create_future(), time.monotonic())
            self.waiting[key] = work
            self.counters["queue_peak"] = max(len(self.waiting), self.counters["queue_peak"])
            session.counters["queue_peak"] = max(len(self.waiting), session.counters["queue_peak"])
        work.owners[sid] = (session.epoch, visible)
        return work

    def register(self, sid, plan):
        now = time.monotonic()
        self.sample(now)
        for other, state in list(self.sessions.items()):
            if now - state.touched > SESSION_SECONDS:
                self.reset(other)
        session = self.sessions.get(sid)
        lane = f"{plan.strategy}:{sid}" if plan.isolated else plan.strategy
        if session and (plan.epoch <= session.epoch or session.lane != lane):
            raise HTTPException(409, "图块计划已过期")
        if not session and len(self.sessions) >= MAX_SESSIONS:
            raise HTTPException(503, "图块会话已满，请重试")
        visible = list(dict.fromkeys(
            [(lane, pane.revision, *coord) for pane in (plan.left, plan.right) for coord in pane.visible]))
        peers = {key: (lane, plan.right.revision if key[1] == plan.left.revision else plan.left.revision, *key[2:])
                 for key in visible}
        priority_pair = plan.strategy in ("C", "D")
        counters = session.counters if session else Counter()
        new = Session(plan.epoch, lane, plan.strategy, now, set(visible), peers, counters=counters)
        self.sessions[sid] = new
        count = 0 if plan.strategy == "D" and self.pressure.stage else PREFETCH_LIMIT
        neighbors = ([(lane, pane.revision, *coord) for coord in pane.nearby] for pane in (plan.left, plan.right))
        nearby = list(dict.fromkeys(key for pair in zip_longest(*neighbors) for key in pair
                                   if key is not None and key not in new.visible))[:count]
        if session and priority_pair:
            desired = new.visible.union(nearby)
            for key, work in list(self.waiting.items()):
                owner = work.owners.get(sid)
                if owner and key not in desired:
                    del work.owners[sid]
                    if not work.owners:
                        self.discard(key, work, new)
        for key in visible:
            self.schedule(new, sid, key, True)
        for key in nearby:
            self.schedule(new, sid, key, False)
        self.pump()

    def pump(self):
        while self.waiting and len(self.running) < WORKERS:
            key = min(self.waiting, key=lambda item: self.priority(self.waiting[item]))
            work = self.waiting.pop(key)
            self.running[key] = work
            self.counters["running_peak"] = max(len(self.running), self.counters["running_peak"])
            task = asyncio.create_task(self.execute(key, work))
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)

    async def execute(self, key, work):
        queue_ms = (time.monotonic() - work.queued_at) * 1000
        self.counters["queue_ms"] += round(queue_ms)
        try:
            tile = await asyncio.to_thread(self.read, self.storage, key)
        except Exception:
            LOG.exception("Tile read failed")
            tile = None
        self.running.pop(key)
        current, stale = [], []
        for sid, (epoch, _) in work.owners.items():
            session = self.sessions.get(sid)
            if session:
                (current if session.epoch == epoch else stale).append(session)
        size = len(tile[0]) if tile else 0
        if not current and tile:
            self.counters["obsolete_reads"] += 1
            self.counters["obsolete_bytes"] += size
            for session in stale:
                session.counters["obsolete_reads"] += 1
                session.counters["obsolete_bytes"] += size
        self.counters["reads" if tile else "failed"] += 1
        self.counters["read_bytes"] += size
        for session in current:
            session.counters["reads" if tile else "failed"] += 1
            session.counters["read_bytes"] += size
            session.counters["queue_ms"] += round(queue_ms)
            if tile:
                session.ready.add(key)
        if tile and (current or work.mode == "B" and stale):
            self.cache[key] = CachedTile(work.mode, tile,
                                         {(sid, epoch) for sid, (epoch, visible) in work.owners.items() if visible})
            self.cache_bytes += size
            self.mode_bytes[work.mode] += size
            self.trim()
            self.counters["cache_peak"] = max(self.cache_bytes, self.counters["cache_peak"])
        work.future.set_result(tile)
        self.pump()

    async def get(self, sid, epoch, revision, level, col, row):
        session = self.sessions.get(sid)
        if not session or session.epoch != epoch:
            raise HTTPException(409, "图块视口已过期")
        key = (session.lane, revision, level, col, row)
        if key not in session.visible:
            raise HTTPException(422, "图块不在当前视口计划内")
        session.touched = time.monotonic()
        session.counters["requests"] += 1
        self.counters["requests"] += 1
        cached = self.cache.get(key)
        if cached:
            self.cache.move_to_end(key)
            key_type = "primed" if (sid, epoch) in cached.primed else "hits"
            session.counters[key_type] += 1
            self.counters[key_type] += 1
            return cached.payload
        work = self.schedule(session, sid, key, True)
        if not work:
            raise HTTPException(503, "图块队列已满，请重试")
        self.pump()
        tile = await asyncio.shield(work.future)
        if self.sessions.get(sid) is not session:
            raise HTTPException(409, "图块视口已过期")
        if not tile:
            raise HTTPException(404, "图块文件缺失或超过读取上限")
        return tile

    async def close(self):
        for key, work in list(self.waiting.items()):
            self.discard(key, work)
        await asyncio.gather(*self.tasks)

    def status(self, sid):
        session = self.sessions.get(sid) if sid else None
        return {"memory": self.sample(time.monotonic()), "pressure_stage": self.pressure.stage,
                "queue": len(self.waiting), "running": len(self.running), "cache_bytes": self.cache_bytes,
                "cache_limit": CACHE_BYTES, "max_queue": MAX_QUEUE, "max_workers": WORKERS,
                "total": dict(self.counters), "session": dict(session.counters) if session else None}


@router.post("/tile-work/{session}", status_code=204)
async def plan_tiles(session: UUID, plan: ViewPlan, request: Request):
    request.app.state.tile_work.register(session.hex, plan)


@router.get("/tile-work/{session}/{epoch}/{revision}/{level}/{col}/{row}.png")
async def get_tile(session: UUID, epoch: int, revision: Draft, level: Index, col: Index, row: Index, request: Request):
    payload, digest = await request.app.state.tile_work.get(session.hex, epoch, revision, level, col, row)
    headers = {"Cache-Control": "no-store", "X-Haoli-Layer": "original" if digest else "preview"}
    if digest:
        headers["X-Haoli-Pixel-SHA256"] = digest
    return Response(payload, media_type="image/png", headers=headers)


@router.delete("/tile-work/{session}", status_code=204)
async def drop_tiles(session: UUID, request: Request):
    request.app.state.tile_work.reset(session.hex)


@router.get("/tile-metrics")
async def tile_metrics(request: Request, session: UUID | None = None):
    return request.app.state.tile_work.status(session.hex if session else None)
