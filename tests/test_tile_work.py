import asyncio
from io import BytesIO
from threading import Event
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image

from backend import tile_work
from backend.main import app
from backend.memory import MemoryProbe, PressureBudget, psi_avg10
from backend.tile_work import TileWork, ViewPlan
from test_comparison import import_draft
from test_import_review import data_root, new_album, requires_vips


def test_p5_pressure_stages_hysteresis_and_capability():
    assert psi_avg10("some avg10=7.12 avg60=3.11 avg300=1.0 total=202\nfull avg10=1.0") == 7.12
    assert psi_avg10("full avg10=10") is None
    pressure = PressureBudget()
    busy = {"available": True, "current": 90, "limit": 100, "psi_some_avg10": 6}
    low = {**busy, "current": 60, "psi_some_avg10": 0.5}
    for source, clock, stage in [(busy, 1, 1), (busy, 2, 1), (busy, 4, 2), (low, 8, 2),
                                 (low, 13, 1), (low, 20, 1), (low, 22, 0)]:
        pressure.update(source, clock)
        assert pressure.stage == stage
    pressure.update(busy, 24)
    pressure.update({"available": False}, 25)
    assert pressure.stage == 0


def test_p68_requires_finite_v2_limit_and_readable_group_psi(tmp_path):
    probe = MemoryProbe()
    probe.version, probe.path = 2, tmp_path
    (tmp_path / "memory.current").write_text("104857600")
    (tmp_path / "memory.max").write_text("536870912")
    pressure = tmp_path / "memory.pressure"
    assert not probe.sample()["available"]
    pressure.write_text("some avg10=0.00 avg60=0.00 avg300=0.00 total=0")
    assert probe.sample()["available"]
    (tmp_path / "memory.max").write_text("max")
    assert not probe.sample()["available"]
    (tmp_path / "memory.max").write_text("536870912")
    pressure.write_text("some avg10=nan")
    assert not probe.sample()["available"]


def test_p69_psi_alone_triggers_and_releases_d_budget():
    policy = PressureBudget()

    def update(now, psi):
        policy.update({"available": True, "current": 25, "limit": 100, "psi_some_avg10": psi}, now)
        return policy.stage

    assert [update(t, psi) for t, psi in [(0, 0), (1, 5), (2, 6), (3, 5), (11, 2),
                                            (12, 1), (19, 0), (20, 0)]] == [0, 1, 1, 2, 2, 1, 1, 0]


class Unavailable:
    def sample(self):
        return {"available": False, "current": None, "limit": None}


def schedule_plan(epoch, visible, nearby=()):
    return ViewPlan(epoch=epoch, strategy="C",
                    left={"revision": "1" * 32, "visible": visible, "nearby": nearby},
                    right={"revision": "2" * 32, "visible": visible, "nearby": nearby})


def test_p5_pair_priority_dedup_and_stale_work(monkeypatch):
    monkeypatch.setattr(tile_work, "WORKERS", 1)
    monkeypatch.setattr(tile_work, "MAX_QUEUE", 6)
    started = []
    first = Event()
    third = Event()

    def read(_storage, key):
        started.append(key)
        if len(started) == 1:
            assert first.wait(3)
        if key[3] == 3:
            assert third.wait(3)
        return bytes(128), "original"

    async def run():
        work = TileWork(None, Unavailable(), read)
        sid = uuid4().hex
        work.register(sid, schedule_plan(1, [(4, 0, 0), (4, 1, 0)], [(4, 2, 0)]))
        old = work.sessions[sid]
        first.set()
        left = "1" * 32
        right = "2" * 32
        results = await asyncio.gather(work.get(sid, 1, left, 4, 0, 0), work.get(sid, 1, left, 4, 0, 0),
                                       work.get(sid, 1, right, 4, 0, 0))
        assert results[0] == results[1] == results[2]
        assert [(key[1], key[3]) for key in started[:2]] == [(left, 0), (right, 0)]
        assert started.count(("C", left, 4, 0, 0)) == 1
        await work.close()

        work.register(sid, schedule_plan(2, [(4, 3, 0)], [(4, 4, 0)]))
        while not any(key[3] == 3 for key in started):
            await asyncio.sleep(0.005)
        work.register(sid, schedule_plan(3, [(4, 5, 0)]))
        third.set()
        assert await work.get(sid, 3, right, 4, 5, 0) == (bytes(128), "original")
        assert work.counters["obsolete_bytes"] >= 128
        assert ("C", left, 4, 3, 0) not in work.cache
        assert work.counters["queue_peak"] <= 6
        assert work.counters["running_peak"] == 1
        assert work.sessions[sid].counters is old.counters
        await work.close()

    asyncio.run(run())


def test_p5_lru_accounts_for_bytes_and_preserves_recent_hit(monkeypatch):
    monkeypatch.setattr(tile_work, "CACHE_BYTES", 210)
    sizes = {0: 75, 1: 110, 2: 100}

    async def run():
        work = TileWork(None, Unavailable(), lambda _, key: (bytes(sizes[key[3]] if key[1][0] == "1" else 2), None))
        sid = uuid4().hex
        left = "1" * 32
        right = "2" * 32
        def plan(epoch, *cols):
            return ViewPlan(epoch=epoch, strategy="C", left={"revision": left, "visible": [(4, col, 0) for col in cols], "nearby": []},
                            right={"revision": right, "visible": [], "nearby": []})
        work.register(sid, plan(1, 0, 1))
        await asyncio.gather(work.get(sid, 1, left, 4, 0, 0), work.get(sid, 1, left, 4, 1, 0))
        work.register(sid, plan(2, 0))
        await work.get(sid, 2, left, 4, 0, 0)
        assert work.sessions[sid].counters["hits"] == 1
        work.register(sid, plan(3, 2))
        await work.get(sid, 3, left, 4, 2, 0)
        assert set(key[3] for key in work.cache) == {0, 2}
        assert work.cache_bytes == 175
        assert work.counters["cache_peak"] <= 210
        await work.close()

    asyncio.run(run())


@requires_vips
def test_p5_same_imported_tile_across_strategies(monkeypatch, tmp_path):
    data_root(monkeypatch, tmp_path)
    with TestClient(app) as browser:
        album = new_album(browser)
        first_image = Image.new("RGB", (640, 520), (21, 30, 40))
        second_image = first_image.copy()
        second_image.putpixel((170, 5), (0, 30, 90))
        first = import_draft(browser, album, first_image)["revision_id"]
        second = import_draft(browser, album, second_image, first)["revision_id"]
        expected = browser.get(f"/api/revisions/{second}/tiles/10/0/0.png")
        for strategy in "BCD":
            session = uuid4().hex
            pane = {"visible": [[10, 0, 0]], "nearby": [[10, 1, 0]]}
            route = f"/api/tile-work/{session}"
            plan = {"epoch": 1, "strategy": strategy, "isolated": True,
                    "left": {**pane, "revision": first}, "right": {**pane, "revision": second}}
            assert browser.post(route, json=plan).status_code == 204
            tile = browser.get(f"{route}/1/{second}/10/0/0.png")
            assert tile.status_code == 200 and tile.content == expected.content
            assert tile.headers["X-Haoli-Pixel-SHA256"] == expected.headers["X-Haoli-Pixel-SHA256"]
            assert tile.headers["cache-control"] == "no-store"
            assert Image.open(BytesIO(tile.content)).getpixel((170, 5)) == (0, 30, 90)
            assert browser.get(f"{route}/1/{second}/10/1/0.png").status_code == 422
            assert browser.post(route, json={**plan, "epoch": 2}).status_code == 204
            assert browser.get(f"{route}/1/{second}/10/0/0.png").status_code == 409
            stats = browser.get(f"/api/tile-metrics?session={session}").json()
            assert stats["cache_bytes"] <= stats["cache_limit"]
            assert browser.delete(route).status_code == 204
