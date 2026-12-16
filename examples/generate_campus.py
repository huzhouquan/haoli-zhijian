"""Render the three original Chengchuan University plans as RGB PNGs."""

import argparse
from functools import lru_cache
import math
from pathlib import Path
import random
import struct
import zlib

from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
FONT = Path(__file__).with_name("fonts") / "ChengchuanSans.ttf"
SEED = 20261217
SHEET = 1024
SIZES = (2048, 16384)
PAPER = "#faf7ed"
INK = "#253d36"
MUTED = "#52645a"
GRID = "#e1e3d4"
TEAL = "#176958"
WATER = "#a9cec6"
PARK = "#e0e9d2"
ROAD_EDGE = "#cfceba"
ROAD = "#f9f5e6"


@lru_cache(maxsize=None)
def font(size):
    return ImageFont.truetype(FONT, size, layout_engine=ImageFont.Layout.BASIC)


class Strip:
    def __init__(self, image, scale, top):
        self.draw = ImageDraw.Draw(image)
        self.scale = scale
        self.top = top
        self.bottom = top + image.height

    def point(self, point):
        x, y = point
        return round(x * self.scale), round(y * self.scale) - self.top

    def box(self, bounds):
        x1, y1, x2, y2 = bounds
        return self.point((x1, y1)), self.point((x2, y2))

    def rect(self, bounds, fill=None, outline=None, width=1):
        self.draw.rectangle(self.box(bounds), fill=fill, outline=outline, width=round(width * self.scale))

    def polygon(self, points, fill, outline=None, width=1):
        self.draw.polygon([self.point(p) for p in points], fill, outline, width=round(width * self.scale))

    def line(self, points, color, width=1):
        self.draw.line([self.point(p) for p in points], color, width=max(1, round(width * self.scale)), joint="curve")

    def circle(self, x, y, radius, fill, outline=None):
        self.draw.ellipse(self.box((x-radius, y-radius, x+radius, y+radius)), fill, outline, width=self.scale)

    def text(self, x, y, value, size=12, color=INK, anchor="lm", bold=False):
        if self.top - size * self.scale * 2 < y * self.scale < self.bottom + size * self.scale * 2:
            self.draw.text(
                self.point((x, y)), value, fill=color, font=font(round(size * self.scale)),
                anchor=anchor, stroke_width=round(self.scale * 0.45) if bold else 0,
            )


def river_bank(y):
    return 655 + 49 * math.sin((y - 193) / 145) + 13 * math.sin((y - 180) / 42)


def draw_land(d, seed):
    d.rect((52, 183, 799, 875), "#eef0df")
    for x in range(88, 800, 52):
        d.line([(x, 183), (x, 875)], GRID, 0.5)
    for y in range(224, 875, 52):
        d.line([(52, y), (799, y)], GRID, 0.5)

    park_shapes = (
        [(54,185),(400,185),(373,216),(313,236),(184,241),(144,290),(54,300)],
        [(54,435),(132,420),(194,452),(204,532),(158,587),(54,567)],
        [(451,254),(522,225),(608,248),(625,293),(584,344),(480,323)],
        [(539,664),(634,628),(668,729),(656,805),(591,846),(525,810)],
        [(55,767),(85,775),(158,861),(315,837),(342,875),(55,875)],
        [(704,750),(796,725),(798,874),(705,874)],
    )
    for shape in park_shapes:
        d.polygon(shape, PARK, "#cbd6bd")

    ys = list(range(183, 874, 5)) + [875]
    left_bank = [(river_bank(y) - 15, y) for y in ys]
    right_bank = [(river_bank(y) + 24, y) for y in ys]
    d.polygon(left_bank + right_bank[::-1], WATER)
    for bank in (left_bank, right_bank):
        d.line(bank, "#83b2a6", 1.2)
    for y in range(215, 857, 21):
        x = river_bank(y)
        d.line([(x-6,y),(x+6,y+2),(x+13,y+1)], "#cbe3d9", 1.2)
    d.polygon([(706,187),(795,187),(795,299),(766,295),(743,260),(722,258)], "#dfe8cf")

    rng = random.Random(seed)
    for left, top, right, bottom in [
        (62,193,361,217), (62,229,143,274), (69,468,117,554),
        (468,252,590,302), (551,702,622,793), (71,836,111,863),
        (135,847,292,867), (727,790,790,860), (741,198,785,241),
    ]:
        for _ in range(max(8, (right-left) * (bottom-top) // 450)):
            x, y = rng.randint(left, right), rng.randint(top, bottom)
            radius = rng.uniform(2.2, 5.4)
            d.circle(x+1, y+1.6, radius, "#c6d3ad")
            d.circle(x, y, radius, rng.choice(("#9fb788", "#b2c69a", "#87a679", "#cad6b2")))

    for x, y, w, h in [(99,474,76,112), (352,715,116,105)]:
        d.rect((x,y,x+w,y+h), "#cad4b3", "#a7b896")
        d.rect((x+5,y+5,x+w-5,y+h-5), "#d5ddbf", "#f2f1dd")
        d.line([(x+5,y+h/2),(x+w-5,y+h/2)], "#f5f0da")
        d.circle(x+w/2, y+h/2, 9, "#d5ddbf", "#f5f0da")


def draw_streets(d):
    main = [
        [(53,323),(173,323),(202,294),(355,294),(383,321),(619,321),(653,301),(799,301)],
        [(54,604),(174,604),(197,581),(313,581),(352,542),(487,542),(509,558),(632,558),(649,541),(798,541)],
        [(114,875),(114,807),(182,738),(182,407),(202,388),(202,183)],
        [(401,874),(401,848),(475,774),(475,619),(453,584),(453,452),(471,432),(471,339),(451,322),(451,182)],
        [(798,709),(729,709),(711,729),(637,729),(603,699),(487,699),(458,671),(258,671),(235,700),(183,700)],
        [(702,186),(702,245),(722,265),(722,336),(749,359),(749,489),(727,514),(727,607),(746,631),(746,709)],
    ]
    paths = [
        [(61,390),(182,390),(213,412),(294,412),(321,389),(382,389),(410,412),(453,412)],
        [(183,503),(234,503),(255,483),(358,483),(387,508),(454,508)],
        [(317,672),(317,761),(302,778),(278,778),(248,808),(112,808)],
        [(470,395),(600,395),(617,408),(760,408),(798,387)],
        [(491,602),(572,602),(591,624),(640,624),(679,613),(727,613)],
        [(61,741),(127,741),(154,713),(183,713)],
        [(404,847),(506,847),(531,823),(687,823),(735,796),(799,796)],
        [(560,729),(560,811),(545,828)],
    ]
    for roads, width in ((paths, 7), (main, 14)):
        for points in roads:
            d.line(points, ROAD_EDGE, width + 2)
        for points in roads:
            d.line(points, ROAD, width)

    d.text(247, 292, "明德大道", 9, MUTED)
    d.text(84, 603, "知行路", 9, MUTED)
    d.text(520, 695, "南苑路", 9, MUTED)
    d.text(705, 392, "澄川河", 11, "#3e736a", "mm")
    d.text(641, 537, "知行桥", 8, MUTED, "ms")


def building(d, x, y, w, h, name, code, kind, turn=False):
    palette = {"study": ("#d3b894", "#a48966"), "public": ("#c8ba9a", "#978d72"), "home": ("#d6c3aa", "#a18b74")}
    fill, edge = palette[kind]
    shape = [(0,0),(w-9,0),(w,9),(w,h),(0,h)] if not turn else [(0,0),(w,0),(w,h),(w*.46,h),(w*.46,h*.69),(0,h*.69)]
    d.polygon([(x+a+3,y+b+4) for a,b in shape], "#c5c9b1")
    d.polygon([(x+a,y+b) for a,b in shape], fill, edge)
    d.line([(x+5,y+6),(x+w-12,y+6)], "#ebe0ca")
    for offset in range(12, w-12, 8):
        d.line([(x+offset,y+10),(x+offset,y+14)], edge, 0.7)
    d.text(x+w/2, y+h*0.40, name, 12, INK, "mm", bold=True)
    d.text(x+w/2, y+h*0.72, code, 8.5, MUTED, "mm")


def draw_buildings(d, version):
    for x, y, w, h, name, code, kind, turn in [
        (77,337,83,40,"西苑一舍","W-01","home",False),
        (219,326,79,53,"明理楼","A-01","study",False),
        (328,333,105,66,"信息楼","A-02","study",False),
        (484,335,103,44,"格致楼","A-03","study",True),
        (261,426,114,48,"第一教学楼","A-04","study",True),
        (481,420,124,86,"图书馆","B-01","public",False),
        (207,513,97,45,"艺术楼","A-05","study",False),
        (367,554,67,54,"校史馆","B-02","public",True),
        (516,594,83,38,"学生活动中心","B-03","public",False),
        (756,323,37,54,"会堂","B-04","public",False),
        (740,426,52,50,"东苑二舍","E-02","home",True),
        (213,718,78,43,"南苑食堂","S-01","public",True),
        (340,782,72,36,"体育馆","S-02","public",False),
        (502,750,48,38,"能源站","S-03","home",False),
        (757,644,39,50,"东门","G-02","public",False),
    ]:
        building(d, x, y, w, h, name, code, kind, turn)

    d.rect((401,377,428,391), "#ede0c8", "#ad9572")
    d.text(414.5, 384, "A203" if version == 1 else "A208", 9, INK, "mm", bold=True)
    d.text(134, 564, "西操场", 10, MUTED, "mm")
    d.text(393, 752, "南广场", 10, MUTED, "mm")
    d.text(584, 792, "听澜园", 12, MUTED, "mm")
    d.text(111, 827, "南门", 14, INK, "mm", bold=True)
    d.text(72, 693, "西门", 12, INK)


def draw_arrow(d, x, y, upwards):
    points = [(-8, 4), (-18, 4), (-18, -4), (-8, -4), (-8, -9), (5, 0), (-8, 9)]
    if upwards:
        points = [(b, -a) for a, b in points]
    d.polygon([(x+a, y+b) for a,b in points], TEAL, PAPER, 1)


def draw_route(d, version):
    route_edit = [(261,625),(308,625),(334,650)] if version == 1 else [(261,676),(306,676),(334,650)]
    points = [
        (116,805),(163,757),(196,723),(196,673),(221,650),(236,650),
        *route_edit, (354,650),(396,650),(420,626),(475,626),(519,581),
        (579,581),(608,552),(652,552),(679,531),
    ]
    d.line(points, "#fffaf0", 7)
    d.line(points, TEAL, 3.3)
    for n, x, y in [(1,116,805),(2,196,723),(3,420,626),(4,579,581)]:
        d.circle(x, y, 8, PAPER, TEAL)
        d.text(x, y, str(n), 8, TEAL, "mm", bold=True)
    draw_arrow(d, 683, 530, version == 3)
    d.text(613, 490, "东入口", 10, TEAL)
    d.text(677, 576, "北侧无障碍入口", 8, MUTED, "mm")


def draw_margin(d, version):
    d.rect((40, 40, 984, 984), outline="#9aa78f")
    d.line([(52,153),(971,153)], "#98a98f")
    d.text(55, 65, "澄川大学  /  CHENGCHUAN UNIVERSITY", 10, TEAL, bold=True)
    d.text(52, 111, "校园导览图", 40, INK, bold=True)
    d.text(359, 118, "CAMPUS WAYFINDING PLAN", 13, MUTED)
    d.text(970, 75, "无障碍导览与楼宇索引", 12, INK, "rm")
    d.text(970, 109, "南园校区 · 导览服务中心", 10, MUTED, "rm")

    d.rect((52, 183, 799, 875), outline="#a7b196")
    for index, x in enumerate(range(110, 800, 102)):
        d.text(x, 171, chr(65+index), 9, MUTED, "mm")
    for index, y in enumerate(range(235, 860, 98), 1):
        d.text(60, y, str(index), 8, MUTED, "lm")

    d.rect((815,183,971,875), "#f4f1e4", "#c7c9b3")
    d.text(829, 204, "楼宇索引", 16, INK, bold=True)
    d.text(829, 230, "BUILDING INDEX", 9, MUTED)
    for index, (code, label) in enumerate([
        ("A-01", "明理楼"), ("A-02", "信息楼"), ("A-03", "格致楼"),
        ("A-04", "第一教学楼"), ("B-01", "图书馆"), ("B-02", "校史馆"),
        ("B-03", "学生活动中心"), ("S-01", "南苑食堂"),
    ]):
        y = 257 + index*32
        d.line([(828,y+13),(958,y+13)], "#d9d8c7", 0.6)
        d.text(830, y, code, 9, TEAL)
        d.text(872, y, label, 10, INK)

    d.text(829, 528, "图例", 16, INK, bold=True)
    for index, (fill, label) in enumerate([("#d3b894","教学建筑"),(PARK,"公共绿地"),(WATER,"河流与水面"),(ROAD,"校园道路")]):
        y = 561 + index*27
        d.rect((831,y-5,845,y+5), fill, "#aab69f")
        d.text(855, y, label, 10, MUTED)
    d.line([(830,680),(846,680)], TEAL, 2.5)
    d.text(855, 680, "无障碍导览线", 10, INK)
    draw_arrow(d, 846, 710, version == 3)
    d.text(855, 710, "右行入馆" if version < 3 else "向北入馆", 10, INK)

    d.text(861, 769, "N", 11, INK, "mm", bold=True)
    d.polygon([(861,782),(852,810),(861,805)], TEAL)
    d.polygon([(861,782),(870,810),(861,805)], "#9aaf99")
    d.line([(887,826),(951,826)], INK, 1.3)
    for x in (887,919,951):
        d.line([(x,821),(x,831)], INK, 1.1)
    d.text(887, 842, "0", 8, MUTED, "mm")
    d.text(950, 842, "100 m", 8, MUTED, "rm")

    d.line([(52,897),(971,897)], "#a9b39c")
    d.text(54, 920, "南门 → 西苑 → 南广场 → 图书馆", 14, TEAL, bold=True)
    d.text(54, 950, "步行路线示意 · 图中距离以比例尺为准", 10, MUTED)
    d.text(969, 922, "校园公共服务导览", 11, INK, "rm")
    d.text(969, 949, "CCU / WAYFINDING", 9, MUTED, "rm")


def strips(size, seed, version):
    for top in range(0, size, 512):
        image = Image.new("RGB", (size, min(512, size - top)), PAPER)
        d = Strip(image, size // SHEET, top)
        draw_land(d, seed)
        draw_streets(d)
        draw_buildings(d, version)
        draw_route(d, version)
        draw_margin(d, version)
        yield image


def png_chunk(stream, kind, content):
    stream.write(struct.pack(">I", len(content)))
    stream.write(kind + content)
    stream.write(struct.pack(">I", zlib.crc32(content, zlib.crc32(kind))))


def render(path, size, seed, version):
    compressor = zlib.compressobj(level=6)
    stride = size * 3
    with path.open("wb") as stream:
        stream.write(b"\x89PNG\r\n\x1a\n")
        png_chunk(stream, b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
        for strip in strips(size, seed, version):
            pixels = strip.tobytes()
            rows = b"".join(b"\0" + pixels[index:index + stride] for index in range(0, len(pixels), stride))
            compressed = compressor.compress(rows)
            if compressed:
                png_chunk(stream, b"IDAT", compressed)
        png_chunk(stream, b"IDAT", compressor.flush())
        png_chunk(stream, b"IEND", b"")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--size", type=int, choices=SIZES, default=SIZES[0])
    parser.add_argument("--seed", type=int, default=SEED)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    default_output = "frontend/public/samples/campus" if args.size == SIZES[0] else "data/campus-full"
    output = args.output or ROOT / default_output
    output.mkdir(parents=True, exist_ok=True)
    for version in range(1, 4):
        destination = output / f"campus-v{version}.png"
        render(destination, args.size, args.seed, version)
        print(f"{destination.name}: {args.size}x{args.size} RGB8, seed={args.seed}, {destination.stat().st_size} bytes")


if __name__ == "__main__":
    main()
