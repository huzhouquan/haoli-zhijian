"""Import an RGB PNG into a lossless, zero-overlap Deep Zoom pyramid."""

import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import struct
import sys
from threading import Thread
import time
import zlib


TILE_SIZE = 512
RULE_VERSION = 1
MAX_SIDE = 16384
BUFFER = 1 << 20
DISK_MARGIN = 64 << 20


class InvalidImage(ValueError):
    pass


def inspect_png(path):
    """Check the original byte stream, including CRCs, before native decoding."""
    source_hash = hashlib.sha256()
    with path.open("rb") as source:
        def read(size):
            data = source.read(size)
            if len(data) != size:
                raise InvalidImage("PNG 文件不完整")
            source_hash.update(data)
            return data

        if read(8) != b"\x89PNG\r\n\x1a\n":
            raise InvalidImage("文件不是 PNG")
        width = height = 0
        image_data = False
        while True:
            length, kind = struct.unpack(">I4s", read(8))
            checksum = zlib.crc32(kind)
            if length >= 2 ** 31 or (not width and kind != b"IHDR"):
                raise InvalidImage("PNG 数据块无效")
            if kind == b"IHDR":
                if width or length != 13:
                    raise InvalidImage("PNG 图头无效")
                header = read(length)
                width, height, depth, color, compression, filtering, interlace = struct.unpack(">IIBBBBB", header)
                if not (1 <= width <= MAX_SIDE and 1 <= height <= MAX_SIDE):
                    raise InvalidImage(f"图纸宽高须在 1 至 {MAX_SIDE} 像素之间")
                if (depth, color, compression, filtering) != (8, 2, 0, 0) or interlace not in (0, 1):
                    raise InvalidImage("仅支持无损 8 位 RGB PNG")
                checksum = zlib.crc32(header, checksum)
            else:
                if kind in (b"tRNS", b"acTL"):
                    raise InvalidImage("仅支持无透明通道的单张 RGB PNG")
                if kind == b"IDAT" and length:
                    image_data = True
                remaining = length
                while remaining:
                    amount = min(BUFFER, remaining)
                    checksum = zlib.crc32(read(amount), checksum)
                    remaining -= amount
            if struct.unpack(">I", read(4))[0] != checksum:
                raise InvalidImage("PNG 校验失败，文件可能已损坏")
            if kind == b"IEND":
                if length or not image_data or source.read(1):
                    raise InvalidImage("PNG 结束块无效")
                return width, height, source_hash.hexdigest()


def bytes_on_disk(path):
    return sum(file.stat().st_size for file in path.rglob("*") if file.is_file())


def peak_rss():
    if sys.platform == "linux":
        import resource
        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        class Counters(ctypes.Structure):
            _fields_ = [("size", wintypes.DWORD), ("faults", wintypes.DWORD)] + [
                (field, ctypes.c_size_t) for field in (
                    "peak_rss", "rss", "peak_paged", "paged", "peak_nonpaged",
                    "nonpaged", "pagefile", "peak_pagefile",
                )
            ]

        counters = Counters()
        counters.size = ctypes.sizeof(counters)
        kernel = ctypes.WinDLL("kernel32")
        kernel.GetCurrentProcess.restype = wintypes.HANDLE
        get_memory_info = ctypes.WinDLL("psapi").GetProcessMemoryInfo
        get_memory_info.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
        get_memory_info.restype = wintypes.BOOL
        if get_memory_info(kernel.GetCurrentProcess(), ctypes.byref(counters), counters.size):
            return counters.peak_rss
    return None


def build(job, progress):
    import pyvips

    started = time.monotonic()
    pyvips.cache_set_max(0)
    pyvips.cache_set_max_mem(32 << 20)
    pyvips.cache_set_max_files(16)
    source = job / "input.png"
    target = job / "build"
    target.mkdir()

    progress("校验 PNG", 0.03)
    width, height, source_hash = inspect_png(source)
    expected_size = os.environ.get("HAOLI_EXPECTED_SIZE")
    if expected_size and expected_size != f"{width}x{height}":
        raise InvalidImage("两稿尺寸不同，无法加入此图册")
    if shutil.disk_usage(job).free < width * height * 6 + DISK_MARGIN:
        raise InvalidImage("磁盘可用空间不足，无法安全生成图块")

    progress("生成无损图块", 0.15)
    original = pyvips.Image.pngload(str(source), access="sequential", fail_on="warning")
    if (original.width, original.height, original.bands, original.format) != (width, height, 3, "uchar"):
        raise InvalidImage("解码后的尺度或像素格式不符合 RGB8")
    original.dzsave(
        str(target / "image"), tile_size=TILE_SIZE, overlap=0,
        depth="onepixel", suffix=".png[compression=3,keep=none]",
    )
    del original

    progress("生成预览", 0.72)
    pyvips.Image.thumbnail(str(source), 512, height=512, size="down", fail_on="warning").pngsave(
        str(target / "preview.png"), keep="none"
    )

    max_level = (max(width, height) - 1).bit_length()
    tiles = []
    image_hash = hashlib.sha256(struct.pack(">II", width, height))
    for level in range(max_level + 1):
        scale = 1 << (max_level - level)
        level_width, level_height = math.ceil(width / scale), math.ceil(height / scale)
        for y in range(0, level_height, TILE_SIZE):
            for x in range(0, level_width, TILE_SIZE):
                col, row = x // TILE_SIZE, y // TILE_SIZE
                tile_width, tile_height = min(TILE_SIZE, level_width - x), min(TILE_SIZE, level_height - y)
                tile_path = target / "image_files" / str(level) / f"{col}_{row}.png"
                if not tile_path.is_file():
                    raise InvalidImage("生成的图层缺少图块")
                digest = None
                if level == max_level:
                    tile = pyvips.Image.pngload(str(tile_path), fail_on="warning")
                    if (tile.width, tile.height, tile.bands, tile.format) != (tile_width, tile_height, 3, "uchar"):
                        raise InvalidImage("原图图块尺寸或格式不符")
                    digest = hashlib.sha256(tile.write_to_memory()).digest()
                    image_hash.update(struct.pack(">IIII", x, y, tile_width, tile_height))
                    image_hash.update(digest)
                    digest = digest.hex()
                tiles.append([level, col, row, x, y, tile_width, tile_height, digest])
            if level == max_level:
                progress("计算原图像素摘要", 0.76 + 0.22 * min(y + TILE_SIZE, height) / height)

    return {
        "width": width, "height": height, "max_level": max_level, "tile_size": TILE_SIZE,
        "source_sha256": source_hash, "pixel_sha256": image_hash.hexdigest(),
        "hash_algorithm": "sha256-rgb8-tile-v1", "rule_version": RULE_VERSION,
        "tiles": tiles, "metrics": {
            "engine_seconds": round(time.monotonic() - started, 3), "engine_peak_rss": peak_rss(),
            "vips_cache_limit_bytes": 32 << 20, "output_bytes": bytes_on_disk(target) + source.stat().st_size,
        },
    }


def main(job):
    def progress(stage, fraction):
        print(json.dumps({"stage": stage, "progress": fraction}), flush=True)

    try:
        manifest = build(job, progress)
        (job / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    except Exception as error:
        message = str(error) if isinstance(error, InvalidImage) else "导入失败，请检查 PNG 内容、图像依赖和磁盘空间"
        print(json.dumps({"error": message}), flush=True)
        if not isinstance(error, InvalidImage):
            print(repr(error), file=sys.stderr, flush=True)
        return 1
    return 0


if __name__ == "__main__":
    def watch_parent():
        os.read(sys.stdin.fileno(), 1)
        os._exit(2)

    Thread(target=watch_parent, daemon=True).start()
    raise SystemExit(main(Path(sys.argv[1])))
