from contextlib import closing

from pydantic import BaseModel


class Capability(BaseModel):
    available: bool
    detail: str


def check_sqlite() -> Capability:
    try:
        import sqlite3
    except ImportError:
        return Capability(available=False, detail="Python 的 SQLite 模块不可用")

    try:
        with closing(sqlite3.connect(":memory:")) as connection:
            connection.execute("SELECT 1").fetchone()
    except sqlite3.Error:
        return Capability(available=False, detail="SQLite 查询失败")

    return Capability(available=True, detail=f"SQLite {sqlite3.sqlite_version}")


def check_vips_png() -> Capability:
    try:
        import pyvips
    except (ImportError, OSError):
        return Capability(available=False, detail="无法加载 pyvips 或 libvips")

    version = ".".join(str(pyvips.version(part)) for part in range(3))
    if not all(pyvips.type_find("VipsOperation", name) for name in ("pngload", "pngsave")):
        return Capability(available=False, detail=f"libvips {version} 缺少 PNG 读取或写入能力")

    return Capability(available=True, detail=f"libvips {version} 支持 PNG 读写")
