from contextlib import suppress
import json
import logging
import os
from pathlib import Path
import shutil
import subprocess
import sys
from threading import Event, Thread
import time

from backend.engine.png import bytes_on_disk


LOG = logging.getLogger(__name__)
ACTIVE = ("awaiting", "uploading", "queued", "processing", "cancelling")
MAX_UPLOAD = 1 << 30


def scratch_cleanup(directory):
    for name in ("build", "tmp"):
        if (directory / name).is_dir():
            shutil.rmtree(directory / name)
    for name in ("manifest.json", "engine.log", "engine-error.log"):
        (directory / name).unlink(missing_ok=True)


class Imports:
    def __init__(self, storage):
        self.storage = storage
        self.stop_event = Event()
        self.wake = Event()
        self.thread = Thread(target=self.run, name="png-import", daemon=True)

    def start(self):
        with self.storage.connection(write=True) as db:
            rows = db.execute("SELECT id, state FROM jobs WHERE state IN ('uploading', 'processing', 'cancelling')").fetchall()
            for job in rows:
                directory = self.storage.jobs / job["id"]
                shutil.rmtree(self.storage.revisions / job["id"], ignore_errors=True)
                if job["state"] == "cancelling":
                    shutil.rmtree(directory, ignore_errors=True)
                    db.execute("UPDATE jobs SET state='cancelled', stage='' WHERE id=?", (job["id"],))
                else:
                    scratch_cleanup(directory)
                    (directory / "upload.part").unlink(missing_ok=True)
                    db.execute("UPDATE jobs SET state='failed', stage='', error=? WHERE id=?",
                               ("上次运行中断，可以重试导入", job["id"]))
            # Resolve a crash after committing the revision and before clearing the staging directory.
            for row in db.execute("SELECT id FROM jobs WHERE state IN ('ready', 'cancelled')"):
                shutil.rmtree(self.storage.jobs / row["id"], ignore_errors=True)
        self.thread.start()

    def close(self):
        self.stop_event.set()
        self.wake.set()
        self.thread.join()

    def run(self):
        while not self.stop_event.is_set():
            try:
                with self.storage.connection(write=True) as db:
                    job = db.execute("SELECT * FROM jobs WHERE state='queued' ORDER BY rowid LIMIT 1").fetchone()
                    if job:
                        db.execute("UPDATE jobs SET state='processing', stage='启动图像处理', progress=0 WHERE id=?", (job["id"],))
                if job:
                    self.process(job)
                    continue
            except Exception:
                LOG.exception("Import worker iteration failed")
            self.wake.wait(0.35)
            self.wake.clear()

    def process(self, job):
        job_id = job["id"]
        directory = self.storage.jobs / job_id
        published = self.storage.revisions / job_id
        process = None
        error = None
        manifest = None
        engine_group = None
        begin = time.monotonic()
        scratch_peak = 0
        try:
            scratch_cleanup(directory)
            temporary = directory / "tmp"
            temporary.mkdir()
            env = dict(os.environ, TMPDIR=str(temporary), TEMP=str(temporary), TMP=str(temporary),
                       VIPS_CONCURRENCY="2", VIPS_DISC_THRESHOLD="32m")
            if job["base_revision_id"]:
                with self.storage.connection() as db:
                    base = db.execute("SELECT width,height FROM revisions WHERE id=?", (job["base_revision_id"],)).fetchone()
                env["HAOLI_EXPECTED_SIZE"] = f"{base['width']}x{base['height']}"
            else:
                env.pop("HAOLI_EXPECTED_SIZE", None)
            log = directory / "engine.log"
            with log.open("wb") as stdout, (directory / "engine-error.log").open("wb") as stderr:
                process = subprocess.Popen(
                    [sys.executable, "-m", "backend.engine.png", str(directory)],
                    env=env, stdin=subprocess.PIPE, stdout=stdout, stderr=stderr,
                )
            if sys.platform == "linux":
                with suppress(OSError):
                    engine_group = Path(f"/proc/{process.pid}/cgroup").read_text(encoding="ascii").splitlines()
            with log.open("rb") as stream:
                while True:
                    done = process.poll() is not None
                    stage = None
                    while line := stream.readline():
                        if not line.endswith(b"\n"):
                            stream.seek(-len(line), 1)
                            break
                        record = json.loads(line)
                        if "error" in record:
                            error = record["error"]
                        else:
                            stage = record
                    with suppress(OSError):
                        scratch_peak = max(scratch_peak, bytes_on_disk(directory))
                    with self.storage.connection(write=True) as db:
                        state = db.execute("SELECT state FROM jobs WHERE id=?", (job_id,)).fetchone()["state"]
                        if stage and state == "processing":
                            db.execute("UPDATE jobs SET stage=?, progress=? WHERE id=?", (stage["stage"], stage["progress"], job_id))
                    if done or state == "cancelling" or self.stop_event.wait(0.15):
                        break
            if state == "processing" and not self.stop_event.is_set() and process.returncode == 0:
                manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
                manifest["metrics"].update(
                    elapsed_seconds=round(time.monotonic() - begin, 3), sampled_staging_peak_bytes=scratch_peak,
                )
                if engine_group is not None:
                    manifest["metrics"]["engine_cgroup"] = engine_group
            elif not error:
                error = "导入处理已中断，可以重试"
        except Exception:
            LOG.exception("Could not process job %s", job_id)
            error = "导入处理失败，可以重试"
        finally:
            if process and process.poll() is None:
                process.kill()
                process.wait()
            if process and process.stdin:
                process.stdin.close()
        if error and (directory / "engine-error.log").exists():
            engine_error = (directory / "engine-error.log").read_text(encoding="utf-8", errors="replace").strip()
            if engine_error:
                LOG.warning("PNG engine: %s", engine_error)
        try:
            self.complete(job, directory, published, manifest, error)
        except Exception:
            LOG.exception("Could not publish job %s", job_id)
            shutil.rmtree(published, ignore_errors=True)
            with self.storage.connection(write=True) as db:
                db.execute("UPDATE jobs SET state='failed', stage='', error=? WHERE id=? AND state!='ready'",
                           ("保存图稿失败，可以重试", job_id))

    def complete(self, job, directory, published, manifest, error):
        job_id = job["id"]
        with self.storage.connection(write=True) as db:
            state = db.execute("SELECT state FROM jobs WHERE id=?", (job_id,)).fetchone()["state"]
            base = db.execute("SELECT * FROM revisions WHERE album_id=? ORDER BY number DESC LIMIT 1",
                              (job["album_id"],)).fetchone()
            if state == "cancelling":
                result = "cancelled"
                db.execute("UPDATE jobs SET state='cancelled', stage='', error=NULL WHERE id=?", (job_id,))
            elif not manifest:
                result = "failed"
                scratch_cleanup(directory)
                db.execute("UPDATE jobs SET state='failed', stage='', error=? WHERE id=?", (error, job_id))
            elif ((base["id"] if base else None) != job["base_revision_id"] or
                  (base and (base["width"], base["height"]) != (manifest["width"], manifest["height"]))):
                result = "failed"
                scratch_cleanup(directory)
                db.execute("UPDATE jobs SET state='failed', stage='', error=? WHERE id=?",
                           ("旧稿已变更或两稿尺寸不同，请重新选择图稿", job_id))
            else:
                result = "ready"
                target = directory / "build"
                os.link(directory / "input.png", target / "original.png")
                target.replace(published)
                db.execute(
                    """INSERT INTO revisions(id, album_id, number, filename, width, height, max_level, tile_size,
                       source_sha256, pixel_sha256, hash_algorithm, rule_version)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (job_id, job["album_id"], (base["number"] + 1 if base else 1), job["filename"], *(manifest[key] for key in (
                        "width", "height", "max_level", "tile_size", "source_sha256", "pixel_sha256",
                        "hash_algorithm", "rule_version",
                    ))),
                )
                db.executemany("INSERT INTO tiles VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                               ((job_id, *tile) for tile in manifest["tiles"]))
                db.execute("""UPDATE jobs SET state='ready', stage='', progress=1, revision_id=?, metrics=?
                              WHERE id=?""", (job_id, json.dumps(manifest["metrics"]), job_id))
        if result in ("ready", "cancelled"):
            shutil.rmtree(directory, ignore_errors=True)
