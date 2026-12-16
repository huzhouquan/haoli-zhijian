"""Localize RGB changes using the imported original-tile manifest."""

from collections import defaultdict
from hashlib import sha256
from itertools import product
import re
import struct


RUN = re.compile(rb"\xff+")
MAX_OUTLINES = 2500


class ComparisonUnsafe(ValueError):
    """The available evidence cannot support a pixel comparison."""


def checked_grid(revision, rows):
    width, height, size = revision["width"], revision["height"], revision["tile_size"]
    if revision["hash_algorithm"] != "sha256-rgb8-tile-v1" or size != 512:
        raise ComparisonUnsafe("两稿的摘要算法或图块规则不一致")
    expected = [(x // size, y // size, x, y, min(size, width - x), min(size, height - y))
                for y in range(0, height, size) for x in range(0, width, size)]
    if len(rows) != len(expected):
        raise ComparisonUnsafe("原图摘要缺失，需全量重审")
    digest = sha256(struct.pack(">II", width, height))
    grid = {}
    for tile, position in zip(rows, expected):
        col, row, x, y, tile_width, tile_height = position
        if tuple(tile[key] for key in ("col", "row", "x", "y", "width", "height")) != position:
            raise ComparisonUnsafe("原图图块坐标或边缘尺寸不一致")
        try:
            hashed = bytes.fromhex(tile["pixel_sha256"] or "")
        except ValueError:
            hashed = b""
        if len(hashed) != 32:
            raise ComparisonUnsafe("原图摘要不完整，需全量重审")
        digest.update(struct.pack(">IIII", x, y, tile_width, tile_height))
        digest.update(hashed)
        grid[col, row] = tile
    if digest.hexdigest() != revision["pixel_sha256"]:
        raise ComparisonUnsafe("整稿摘要与图块摘要不一致")
    return grid


def tile_path(root, revision, col, row):
    return root / revision["id"] / "image_files" / str(revision["max_level"]) / f"{col}_{row}.png"


def tile_delta(vips, root, old, new, coord, a, b):
    images = []
    for revision, tile in ((old, a), (new, b)):
        try:
            image = vips.Image.pngload(str(tile_path(root, revision, *coord)), fail_on="warning")
            if (image.width, image.height, image.bands, image.format) != (tile["width"], tile["height"], 3, "uchar"):
                raise ComparisonUnsafe("原图图块像素格式或尺寸异常")
            if sha256(image.write_to_memory()).hexdigest() != tile["pixel_sha256"]:
                raise ComparisonUnsafe("原图图块与导入时的摘要不一致")
            images.append(image)
        except vips.Error as error:
            raise ComparisonUnsafe("原图图块缺失或损坏") from error
    return bytes((images[0] != images[1]).bandor().write_to_memory())


class Patch:
    def __init__(self, x0, x1, y):
        self.bounds = [x0, y, x1, y + 1]
        self.pixels = x1 - x0
        self.parent = None
        self.weight = 1

    def root(self):
        root = self
        while root.parent is not None:
            root = root.parent
        if self is not root:
            self.parent = root
        return root

    def join(self, other):
        a, b = self.root(), other.root()
        if a is b:
            return
        if a.weight < b.weight:
            a, b = b, a
        a.weight += b.weight
        b.parent = a
        a.bounds = [min(a.bounds[0], b.bounds[0]), min(a.bounds[1], b.bounds[1]),
                    max(a.bounds[2], b.bounds[2]), max(a.bounds[3], b.bounds[3])]
        a.pixels += b.pixels

    def record(self):
        return {"bounds": self.bounds, "pixels": self.pixels}

    def add_run(self, x0, x1, y):
        self.bounds = [min(self.bounds[0], x0), self.bounds[1], max(self.bounds[2], x1), y + 1]
        self.pixels += x1 - x0


def merge_rows(previous, current, completed):
    start = 0
    for left, right, patch in current:
        while start < len(previous) and previous[start][1] < left:
            start += 1
        index = start
        while index < len(previous) and previous[index][0] <= right:
            patch.join(previous[index][2])
            index += 1
    active = {patch.root() for _, _, patch in current}
    finished = {patch.root() for _, _, patch in previous} - active
    completed.extend(patch.record() for patch in finished)


def probable_translation(vips, root, old, new, count):
    if not count:
        return False
    try:
        previews = [vips.Image.pngload(str(root / revision["id"] / "preview.png")) for revision in (old, new)]
    except vips.Error:
        return False
    width, height = previews[0].width, previews[0].height
    if min(width, height) < 36 or previews[1].width != width or previews[1].height != height:
        return False
    previous, current = [bytes(image[0].write_to_memory()) for image in previews]
    step = max(1, max(width, height) // 100)
    limit = min(12, min(width, height) // 6)
    # Select high-contrast landmarks so blank margins do not vote for a shift.
    landmarks = [y * width + x
                 for y in range(limit, height - limit, step)
                 for x in range(limit, width - limit, step)
                 if max(abs(previous[y * width + x] - previous[y * width + x + d])
                        for d in (-1, 1, -width, width)) > 15]
    if len(landmarks) < 24:
        return False
    landmarks = landmarks[::max(1, len(landmarks) // 800)]
    original = sum(abs(previous[i] - current[i]) for i in landmarks)
    if original < 18 * len(landmarks):
        return False
    for dx, dy in product(range(-limit, limit + 1), repeat=2):
        if dx or dy:
            offset = dy * width + dx
            shifted = sum(abs(previous[i] - current[i + offset]) for i in landmarks)
            if shifted < original * 0.27 and shifted < 12 * len(landmarks):
                return True
    return False


def compare(root, old, new, old_rows, new_rows):
    import pyvips

    pyvips.cache_set_max(0)
    if any(old[key] != new[key] for key in ("width", "height", "rule_version", "pixel_format", "coordinates")):
        raise ComparisonUnsafe("两稿尺寸、像素规格、坐标约定或复核规则不一致")
    first, second = checked_grid(old, old_rows), checked_grid(new, new_rows)
    candidates = defaultdict(list)
    for (col, row), tile in first.items():
        if tile["pixel_sha256"] != second[col, row]["pixel_sha256"]:
            candidates[row].append(col)
        elif any(not tile_path(root, revision, col, row).is_file() for revision in (old, new)):
            raise ComparisonUnsafe("原图图块缺失，需全量重审")

    patches, grid_patches, previous = [], {}, []
    exact = True
    total = 0
    size = old["tile_size"]
    for row, columns in sorted(candidates.items()):
        decoded = [(col, first[col, row]["width"], tile_delta(
            pyvips, root, old, new, (col, row), first[col, row], second[col, row]
        )) for col in sorted(columns)]
        if row - 1 not in candidates and exact:
            merge_rows(previous, [], patches)
            previous = []
        for local_y in range(min(size, old["height"] - row * size)):
            scanline = []
            y = row * size + local_y
            for col, width, mask in decoded:
                for run in RUN.finditer(mask, local_y * width, (local_y + 1) * width):
                    x0, x1 = (col * size + p - local_y * width for p in run.span())
                    total += x1 - x0
                    key = (col, row)
                    if key not in grid_patches:
                        grid_patches[key] = Patch(x0, x1, y)
                    else:
                        grid_patches[key].add_run(x0, x1, y)
                    if exact:
                        if scanline and scanline[-1][1] == x0:
                            start, _, _ = scanline.pop()
                            scanline.append((start, x1, Patch(start, x1, y)))
                        else:
                            scanline.append((x0, x1, Patch(x0, x1, y)))
            if exact:
                merge_rows(previous, scanline, patches)
                previous = scanline
                if len(patches) > MAX_OUTLINES:
                    exact = False
                    patches.clear()
                    previous.clear()

    if exact:
        merge_rows(previous, [], patches)
    if len(patches) > MAX_OUTLINES or not exact:
        exact = False
        # Keep bounded localization for dense noise, joining touching dirty grids conservatively.
        for (col, row), patch in grid_patches.items():
            for offset in ((-1, 0), (-1, -1), (0, -1), (1, -1)):
                neighbor = grid_patches.get((col + offset[0], row + offset[1]))
                if neighbor:
                    patch.join(neighbor)
        patches = [patch.record() for patch in {part.root() for part in grid_patches.values()}]
    patches.sort(key=lambda patch: (patch["bounds"][1], patch["bounds"][0], patch["pixels"]))
    return {
        "groups": patches, "tiles": [list(tile) for tile in sorted(grid_patches, key=lambda item: (item[1], item[0]))],
        "pixels": total, "exact": exact, "shift": probable_translation(pyvips, root, old, new, total),
    }
