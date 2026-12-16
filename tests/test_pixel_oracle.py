from PIL import Image
import pytest

from pixel_oracle import compare


@pytest.mark.parametrize("edits,tiles,groups", [
    ([(20, 20)], [[0, 0]], [([20, 20, 21, 21], 1)]),
    ([(511, 511), (512, 512), (513, 512)], [[0, 0], [1, 1]], [([511, 511, 514, 513], 3)]),
    ([(1024, 516)], [[2, 1]], [([1024, 516, 1025, 517], 1)]),
    ([(0, 0), (1024, 516), (26, 27)], [[0, 0], [2, 1]], [([0, 0, 1, 1], 1), ([26, 27, 27, 28], 1), ([1024, 516, 1025, 517], 1)]),
    ([], [], []),
])
def test_independent_oracle(tmp_path, edits, tiles, groups):
    original = Image.new("RGB", (1025, 517), (240, 234, 217))
    changed = original.copy()
    for point in edits:
        changed.putpixel(point, (240, 233, 217))
    left, right = tmp_path / "old.png", tmp_path / "new.png"
    original.save(left, compress_level=0)
    changed.save(right, compress_level=9)
    assert left.read_bytes() != right.read_bytes()
    assert compare(left, right) == {
        "width": 1025, "height": 517, "pixels": len(edits), "tiles": tiles,
        "groups": [{"bounds": bounds, "pixels": pixels} for bounds, pixels in groups],
    }
