from pathlib import Path
from tempfile import TemporaryDirectory

from backend.capabilities import check_vips_png


def main() -> None:
    capability = check_vips_png()
    if not capability.available:
        raise SystemExit(capability.detail)

    import pyvips

    # Two rows of distinct RGB pixels, so the crop's origin and channel order both matter.
    pixels = bytes.fromhex("ff0000 00ff00 0000ff ffff00 ff00ff 00ffff")
    expected_tile = bytes.fromhex("00ff00 0000ff ff00ff 00ffff")

    with TemporaryDirectory(prefix="haoli-png-") as directory:
        source_path = str(Path(directory) / "source.png")
        tile_path = str(Path(directory) / "tile.png")
        pyvips.Image.new_from_memory(pixels, 3, 2, 3, "uchar").pngsave(source_path)

        source = pyvips.Image.pngload(source_path, access="sequential")
        if (source.width, source.height, source.bands, source.format) != (3, 2, 3, "uchar"):
            raise SystemExit("源 PNG 的尺寸或像素规格不匹配")
        source.crop(1, 0, 2, 2).pngsave(tile_path)

        tile = pyvips.Image.pngload(tile_path, access="sequential")
        if (tile.width, tile.height, tile.bands, tile.format) != (2, 2, 3, "uchar"):
            raise SystemExit("切块 PNG 的尺寸或像素规格不匹配")
        if bytes(tile.write_to_memory()) != expected_tile:
            raise SystemExit("切块 PNG 重读后的 RGB 字节不匹配")

    print(f"PNG 验证通过｜{capability.detail}｜3×2 解码 → 2×2 切块 → 落盘重读｜12 个 RGB 字节一致")


if __name__ == "__main__":
    main()
