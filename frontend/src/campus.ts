export const SIZE = 2048;
export const CAMPUS_NAME = '澄川大学校园导览图';
export type Version = 1 | 2 | 3;
export type Point = { x: number; y: number };
export type Bounds = { x: number; y: number; width: number; height: number };
export type Region = {
  id: string;
  title: string;
  location: string;
  kind: string;
  description: string;
  bounds: Bounds;
};

export const versions: ReadonlyArray<{ id: Version; label: string; summary: string }> = [
  { id: 1, label: '第一稿', summary: '初始导览图' },
  { id: 2, label: '第二稿', summary: '房号与路线' },
  { id: 3, label: '第三稿', summary: '箭头与图例' },
];

// Editorial review areas for the sample walkthrough. They deliberately include context around each point.
export const reviewAreas: Record<Version, readonly Region[]> = {
  1: [
    { id: 'baseline-room', title: '核对信息楼房号', location: '教学区 · 信息楼', kind: '楼宇', description: '从第一稿的楼层标注开始，查看信息楼 A203。', bounds: { x: 730, y: 748, width: 144, height: 57 } },
    { id: 'baseline-route', title: '核对南广场步行路线', location: '西苑 → 南广场', kind: '路线', description: '沿深绿色导览线确认南门至南广场的转向位置。', bounds: { x: 444, y: 1192, width: 290, height: 200 } },
  ],
  2: [
    { id: 'room', title: '信息楼房号更新', location: '教学区 · 信息楼', kind: '房号', description: '信息楼的小房号由 A203 改为 A208。放大查看楼名下方的标牌。', bounds: { x: 730, y: 748, width: 144, height: 57 } },
    { id: 'route', title: '南广场入口路线改道', location: '西苑 → 南广场', kind: '路线', description: '步行线穿过南广场的转弯段向南挪动，核对两端是否仍连续。', bounds: { x: 440, y: 1211, width: 284, height: 186 } },
  ],
  3: [
    { id: 'arrow', title: '东入口箭头改向', location: '知行桥 · 图书馆东侧', kind: '箭头', description: '入口箭头由向东改为向北，查看知行桥东端的指示。', bounds: { x: 1270, y: 966, width: 188, height: 162 } },
    { id: 'legend', title: '图例指引同步更新', location: '右侧图例 · 入馆指引', kind: '图例', description: '核对图例符号和「向北入馆」的说明是否与新入口方向一致。', bounds: { x: 1630, y: 1334, width: 256, height: 140 } },
  ],
};

export function sampleUrl(version: Version) {
  return `/samples/campus/campus-v${version}.png`;
}

export function versionLabel(version: Version) {
  return versions[version - 1].label;
}

export function clamp(value: number, lower: number, upper: number) {
  return Math.max(lower, Math.min(upper, value));
}

export function center(bounds: Bounds): Point {
  return { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) };
}

export function formatPosition(point: Point) {
  return `${point.x}, ${point.y}`;
}
