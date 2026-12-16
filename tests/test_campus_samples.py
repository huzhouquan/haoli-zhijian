"""Independently compare the PNG fixtures and their test-only pixel oracle."""

import argparse
import json
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw


ROOT = Path(__file__).resolve().parents[1]
DEVELOPMENT = ROOT / "frontend/public/samples/campus"
MANIFEST = Path(__file__).with_name("campus_changes.json")


def compare_pair(directory, pair, size, authoring_size, tile_size):
    scale = size // authoring_size
    windows = [tuple(value * scale for value in change["authoring_window"]) for change in pair["changes"]]
    changes = [{"id": change["id"], "bbox": None, "pixels": 0, "tiles": set()} for change in pair["changes"]]

    with Image.open(directory / f"campus-v{pair['from']}.png") as left, Image.open(
        directory / f"campus-v{pair['to']}.png"
    ) as right:
        for image in (left, right):
            assert image.format == "PNG" and image.mode == "RGB" and image.size == (size, size)
            with open(image.filename, "rb") as png:
                assert png.read(26)[24:26] == bytes((8, 2)), "PNG header must specify 8-bit RGB"

        for y in range(0, size, tile_size):
            limit = min(size, y + tile_size)
            slice_box = (0, y, size, limit)
            delta = ImageChops.difference(left.crop(slice_box), right.crop(slice_box))
            if not delta.getbbox():
                continue

            for record, (x0, y0, x1, y1) in zip(changes, windows):
                top, bottom = max(y0, y), min(y1, limit)
                if top >= bottom:
                    continue
                area = delta.crop((x0, top - y, x1, bottom - y))
                bbox = area.getbbox()
                if not bbox:
                    continue

                a, b, c, d = bbox
                bbox = [a + x0, b + top, c + x0, d + top]
                prior = record["bbox"]
                if prior:
                    bbox = [min(prior[0], bbox[0]), min(prior[1], bbox[1]), max(prior[2], bbox[2]), max(prior[3], bbox[3])]
                record["bbox"] = bbox
                channels = area.split()
                visible_delta = ImageChops.lighter(ImageChops.lighter(channels[0], channels[1]), channels[2])
                record["pixels"] += area.width * area.height - visible_delta.histogram()[0]
                for column in range(x0 // tile_size, (x1 - 1) // tile_size + 1):
                    start = max(x0, column * tile_size) - x0
                    end = min(x1, (column + 1) * tile_size) - x0
                    if area.crop((start, 0, end, area.height)).getbbox():
                        record["tiles"].add((column, y // tile_size))
                ImageDraw.Draw(delta).rectangle((x0, top - y, x1 - 1, bottom - y - 1), fill=(0, 0, 0))

            assert delta.getbbox() is None, f"Unexpected pixels in rows [{y}, {limit}) for {pair['from']}→{pair['to']}"

    for record in changes:
        assert record["pixels"] > 0, f"No visible change for {record['id']}"
        record["tiles"] = [list(tile) for tile in sorted(record["tiles"], key=lambda tile: (tile[1], tile[0]))]
    return {"from": pair["from"], "to": pair["to"], "changes": changes}


def verify(directory, size, report_only=False):
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    previous_limit = Image.MAX_IMAGE_PIXELS
    try:
        Image.MAX_IMAGE_PIXELS = size ** 2
        found = [compare_pair(directory, pair, size, manifest["authoring_size"], manifest["tile_size"]) for pair in manifest["pairs"]]
    finally:
        Image.MAX_IMAGE_PIXELS = previous_limit
    route = next(change for change in found[0]["changes"] if change["id"] == "route")
    assert len({column for column, _ in route["tiles"]}) > 1, "The route must change across a vertical tile boundary"
    if not report_only:
        assert found == manifest["measurements"][str(size)], "Pixel coordinates, counts or tile sets differ from the checked-in oracle"
    return found


def test_development_campus_drafts_match_the_pixel_oracle():
    verify(DEVELOPMENT, 2048)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=DEVELOPMENT)
    parser.add_argument("--size", type=int, choices=(2048, 16384), default=2048)
    parser.add_argument("--report", action="store_true", help="Print independently observed values before comparing against the manifest")
    args = parser.parse_args()
    result = verify(args.directory, args.size, report_only=args.report)
    print(json.dumps({"size": args.size, "pairs": result}, indent=2))
