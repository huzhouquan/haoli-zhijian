import { useLayoutEffect, useRef, useState } from 'react';
import type { Box, Revision } from './libraryApi';
import { previewUrl } from './libraryApi';
import { loadBitmap } from './tileLoader';
import type { Coordinate, PairTileLoader } from './tileLoader';

export type Camera = { x: number; y: number; zoom: number };
export type PanelFrame = {
  revision_id: string; level: number; zoom: number; bounds: Box; tiles: [number, number][];
};
export type Painted = { generation: number; frame: PanelFrame; failed: boolean; width: number; height: number };
type Props = {
  revision: Revision; camera: Camera; generation: number; mark?: Box; selected?: Box;
  outlines: readonly Box[];
  side: 'left' | 'right'; onFrame: (painted: Painted | null) => void; onResize: () => void;
  retry: number; onRetry: () => void; loader: PairTileLoader; enabled: boolean;
};
type ImageTile = { x: number; y: number; width: number; height: number; col: number; row: number };

function localTiles(revision: Revision, box: Box, level: number) {
  const scale = 2 ** (revision.max_level - level);
  const size = revision.tile_size * scale;
  const tiles: ImageTile[] = [];
  for (let row = Math.max(0, Math.floor(box.y0 / size)); row < Math.ceil(Math.min(box.y1, revision.height) / size); row++) {
    for (let col = Math.max(0, Math.floor(box.x0 / size)); col < Math.ceil(Math.min(box.x1, revision.width) / size); col++) {
      const x = col * size;
      const y = row * size;
      tiles.push({
        x, y, col, row, width: Math.min(size, revision.width - x), height: Math.min(size, revision.height - y),
      });
    }
  }
  return tiles;
}

export function ComparisonCanvas({ revision, camera, generation, mark, selected, outlines, side, onFrame, onResize, retry, onRetry, loader, enabled }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const thumbnail = useRef<{ bitmap: ImageBitmap | null; ready: Promise<void> } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0, density: 1 });
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [quality, setQuality] = useState<'preview' | 'original'>('preview');

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const resize = () => {
      const { width, height } = element.getBoundingClientRect();
      onResize();
      setSize({ width, height, density: window.devicePixelRatio || 1 });
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    window.addEventListener('resize', resize);
    return () => { observer.disconnect(); window.removeEventListener('resize', resize); };
  }, [onResize]);

  useLayoutEffect(() => {
    const abort = new AbortController();
    const preview = { bitmap: null as ImageBitmap | null, ready: Promise.resolve() };
    preview.ready = loadBitmap(previewUrl(revision.id), abort.signal).then(bitmap => {
      if (abort.signal.aborted) bitmap.close();
      else preview.bitmap = bitmap;
    }).catch(() => {});
    thumbnail.current = preview;
    return () => { abort.abort(); preview.bitmap?.close(); };
  }, [revision.id]);

  const { width, height, density } = size;
  const left = width / 2 - camera.x * camera.zoom;
  const top = height / 2 - camera.y * camera.zoom;

  useLayoutEffect(() => {
    const surface = canvas.current;
    if (!surface || !width || !height) return;
    const ctx = surface.getContext('2d');
    if (!ctx) return;
    const zoom = camera.zoom;
    const visible = { x0: -left / zoom, y0: -top / zoom, x1: (width - left) / zoom, y1: (height - top) / zoom };
    const level = zoom >= 0.99
      ? revision.max_level : Math.max(0, Math.min(revision.max_level - 1, revision.max_level + Math.floor(Math.log2(zoom * density))));
    const tileDistance = ({ x, y, width, height }: ImageTile) =>
      Math.abs((visible.x0 + visible.x1) / 2 - x - width / 2) + Math.abs((visible.y0 + visible.y1) / 2 - y - height / 2);
    const tiles = localTiles(revision, visible, level).sort((a, b) => tileDistance(a) - tileDistance(b));
    const ring = revision.tile_size * 2 ** (revision.max_level - level);
    const nearby = localTiles(revision, {
      x0: visible.x0 - ring, y0: visible.y0 - ring, x1: visible.x1 + ring, y1: visible.y1 + ring,
    }, level).filter(tile => !tiles.some(value => tile.col === value.col && tile.row === value.row))
      .sort((a, b) => tileDistance(a) - tileDistance(b)).slice(0, 24);
    const coord = ({ col, row }: ImageTile): Coordinate => [level, col, row];
    const bitmaps = new Map<ImageTile, ImageBitmap>();
    const abort = new AbortController();
    const missing = new Set<ImageTile>();
    let scheduled = 0;
    onFrame(null);
    setFailed(false);

    function paint() {
      if (!ctx || abort.signal.aborted) return;
      ctx.setTransform(density, 0, 0, density, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.imageSmoothingEnabled = zoom < 1;
      ctx.fillStyle = '#fcfbf2';
      ctx.fillRect(left, top, revision.width * zoom, revision.height * zoom);
      const fallback = thumbnail.current?.bitmap;
      if (fallback) ctx.drawImage(fallback, left, top, revision.width * zoom, revision.height * zoom);
      const originals: [number, number][] = [];
      let present = 0;
      for (const tile of tiles) {
        const bitmap = bitmaps.get(tile);
        if (!bitmap) continue;
        ctx.drawImage(bitmap, left + tile.x * zoom, top + tile.y * zoom, tile.width * zoom, tile.height * zoom);
        present++;
        if (level === revision.max_level) originals.push([tile.col, tile.row]);
      }
      const error = missing.size > 0;
      setLoading(!fallback && !present && !error);
      setFailed(error);
      setQuality(level === revision.max_level && present === tiles.length && present > 0 ? 'original' : 'preview');
      onFrame({ generation, failed: error, width, height,
        frame: { revision_id: revision.id, level, zoom, bounds: visible, tiles: originals } });
    }

    function repaint() {
      if (!abort.signal.aborted) {
        cancelAnimationFrame(scheduled);
        scheduled = requestAnimationFrame(paint);
      }
    }
    void thumbnail.current?.ready.then(repaint);
    if (enabled) void loader.prepare(side, generation, { revision: revision.id, visible: tiles.map(coord), nearby: nearby.map(coord) })
      .then(() => {
        if (abort.signal.aborted) return;
        for (const tile of tiles) {
          void loader.tile(generation, revision.id, coord(tile), abort.signal).then(bitmap => {
            if (abort.signal.aborted) bitmap.close();
            else bitmaps.set(tile, bitmap);
          }).catch(() => { if (!abort.signal.aborted) missing.add(tile); }).finally(repaint);
        }
      }).catch(() => {
        if (!abort.signal.aborted) for (const tile of tiles) missing.add(tile);
        repaint();
      });
    paint();
    return () => {
      abort.abort();
      cancelAnimationFrame(scheduled);
      for (const image of bitmaps.values()) image.close();
    };
  }, [revision, width, height, density, left, top, camera.zoom, generation, onFrame, retry, loader, side, enabled]);

  function framePosition(box: Box) {
    return { left: left + box.x0 * camera.zoom, top: top + box.y0 * camera.zoom,
      width: (box.x1 - box.x0) * camera.zoom, height: (box.y1 - box.y0) * camera.zoom };
  }

  function frameStyle(box: Box) {
    const { width: boxWidth, height: boxHeight } = framePosition(box);
    return { left: `calc(50% + ${(box.x0 - camera.x) * camera.zoom}px)`,
      top: `calc(50% + ${(box.y0 - camera.y) * camera.zoom}px)`, width: boxWidth, height: boxHeight };
  }

  return (
    <div className={`pair-pane pair-${side}`} data-side={side} aria-label={side === 'left' ? '旧稿画布' : '新稿画布'} ref={host}>
      <canvas ref={canvas} width={Math.max(1, Math.round(width * density))} height={Math.max(1, Math.round(height * density))} />
      {outlines.map((box, index) => {
        const position = framePosition(box);
        if (position.left >= width || position.top >= height || position.left + position.width <= 0 || position.top + position.height <= 0) return null;
        return <div className="pair-outline" key={index} style={frameStyle(box)} aria-hidden="true" />;
      })}
      {mark && <div className="pair-outline" style={frameStyle(mark)} aria-hidden="true" />}
      {selected && <div className="pair-segment" style={frameStyle(selected)} aria-hidden="true" />}
      <span className="pair-quality">{side === 'left' ? '旧稿' : '新稿'} · {loading ? '正在载入' : failed ? '图块缺失' : quality === 'original' ? '原图层' : '预览层'}</span>
      {failed && <div className="pair-failure" role="alert"><span>{side === 'left' ? '旧稿' : '新稿'}图块加载失败</span><button className="button secondary" onClick={onRetry}>重试图块</button></div>}
    </div>
  );
}
