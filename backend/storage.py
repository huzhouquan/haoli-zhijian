from contextlib import contextmanager
import os
from pathlib import Path
import sqlite3


MIGRATIONS = Path(__file__).with_name("migrations")
ROOT = Path(__file__).resolve().parents[1]


class Storage:
    def __init__(self, root=None):
        self.root = Path(root or os.environ.get("HAOLI_DATA_DIR", ROOT / "data" / "app")).resolve()
        self.jobs = self.root / "jobs"
        self.revisions = self.root / "revisions"
        for directory in (self.jobs, self.revisions):
            directory.mkdir(parents=True, exist_ok=True)

    @contextmanager
    def connection(self, write=False):
        db = sqlite3.connect(self.root / "app.sqlite3", timeout=10)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        try:
            if write:
                db.execute("BEGIN IMMEDIATE")
            with db:
                yield db
        finally:
            db.close()

    def initialize(self):
        with self.connection() as db:
            db.execute("PRAGMA journal_mode = WAL")
            version = db.execute("PRAGMA user_version").fetchone()[0]
            migrations = sorted(MIGRATIONS.glob("*.sql"))
            if version > len(migrations):
                raise RuntimeError("Database schema belongs to a newer application")
            for number, path in enumerate(migrations, start=1):
                if number > version:
                    sql = path.read_text(encoding="utf-8")
                    # Table replacement preserves references by keeping the final table name.
                    db.execute("PRAGMA foreign_keys = OFF")
                    try:
                        db.executescript(f"BEGIN IMMEDIATE;\n{sql}\nPRAGMA user_version = {number};")
                        if db.execute("PRAGMA foreign_key_check").fetchone():
                            raise RuntimeError(f"Foreign key failure in migration {number}")
                        db.commit()
                    except BaseException:
                        db.rollback()
                        raise
                    finally:
                        db.execute("PRAGMA foreign_keys = ON")

    def lock_worker(self):
        lock = sqlite3.connect(self.root / "worker.sqlite3", timeout=0, check_same_thread=False)
        try:
            lock.execute("BEGIN IMMEDIATE")
        except sqlite3.Error:
            lock.close()
            raise RuntimeError("Another process is using this data directory") from None
        return lock
