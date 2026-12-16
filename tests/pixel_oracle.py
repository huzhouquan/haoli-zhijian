"""Independent RGB PNG comparison for small test fixtures."""

import argparse
import json
from pathlib import Path

from PIL import Image


def compare(left_path, right_path, tile_size=512):
    if tile_size < 1:
        raise ValueError("Tile size must be positive")
    with Image.open(left_path) as left, Image.open(right_path) as right:
        if any(image.format != "PNG" or image.mode != "RGB" for image in (left, right)):
            raise ValueError("Expected two RGB PNG files")
        if left.size != right.size:
            raise ValueError("The images must have the same dimensions")
        width, height = left.size
        if width * height > 8_000_000:
            raise ValueError("This independent oracle is only for small test fixtures")
        changed = set()
        for y in range(height):
            first = left.crop((0, y, width, y + 1)).tobytes()
            second = right.crop((0, y, width, y + 1)).tobytes()
            changed.update((x // 3, y) for x in range(0, len(first), 3) if first[x:x + 3] != second[x:x + 3])

    tiles = sorted({(x // tile_size, y // tile_size) for x, y in changed}, key=lambda p: (p[1], p[0]))
    count = len(changed)
    groups = []
    while changed:
        seed = changed.pop()
        queue = [seed]
        component = []
        while queue:
            x, y = queue.pop()
            component.append((x, y))
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    point = (x + dx, y + dy)
                    if point in changed:
                        changed.remove(point)
                        queue.append(point)
        xs, ys = zip(*component)
        groups.append({
            "bounds": [min(xs), min(ys), max(xs) + 1, max(ys) + 1],
            "pixels": len(component),
        })
    groups.sort(key=lambda group: (group["bounds"][1], group["bounds"][0], group["pixels"]))
    return {"width": width, "height": height, "pixels": count, "tiles": [list(tile) for tile in tiles], "groups": groups}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("left", type=Path)
    parser.add_argument("right", type=Path)
    parser.add_argument("--tile-size", type=int, default=512)
    args = parser.parse_args()
    print(json.dumps(compare(args.left, args.right, args.tile_size), indent=2))
