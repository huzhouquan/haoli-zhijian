import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Box, Revision } from './libraryApi';
import { previewUrl } from './libraryApi';

export type Camera = { x: number; y: number; zoom: number };
export type PanelFrame = {
  revision_id: string; level: number; zoom: number; bounds: Box; tiles: [number, number][];
};
export type Painted = { generation: number; frame: PanelFrame; failed: boolean; width: number; height: number };
type Props = {
  revision: Revision; camera: Camera; generation: number; mark?: Box; selected?: Box;
  outlines: readonly Box[];
  side: 'left' | 'right'; onFrame: (painted: Painted | null) => void; onResize: () => void;
  retry: number; onRetry: () => void;
};
type ImageTile = { url: string; x: number; y: number; width: number; height: number; col: number; row: number };
const CACHE_LIMIT = 64;

function localTiles(revision: Revision, box: Box, level: number) {
  const scale = 2 ** (revision.max_level - level);
  const size = revision.tile_size * scale;
  const tiles: ImageTile[] = [];
  for (let row = Math.max(0, Math.floor(box.y0 / size)); row < Math.ceil(Math.min(box.y1, revision.height) / size); row++) {
    for (let col = Math.max(0, Math.floor(box.x0 / size)); col < Math.ceil(Math.min(box.x1, revision.width) / size); col++) {
      const x = col * size;
      const y = row * size;
      tiles.push({
        url: `/api/revisions/${revision.id}/tiles/${level}/${col}/${row}.png`,
        x, y, col, row, width: Math.min(size, revision.width - x), height: Math.min(size, revision.height - y),
      });
    }
  }
  return tiles;
}

export function ComparisonCanvas({ revision, camera, generation, mark, selected, outlines, side, onFrame, onResize, retry, onRetry }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const cache = useRef(new Map<string, ImageBitmap>());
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

  useEffect(() => {
    const bitmaps = cache.current;
    return () => { for (const bitmap of bitmaps.values()) bitmap.close(); bitmaps.clear(); };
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
    const tiles = localTiles(revision, visible, level);
    const thumbnail = previewUrl(revision.id);
    const bitmaps = cache.current;
    const abort = new AbortController();
    const active = new Set(tiles.map(tile => tile.url));
    active.add(thumbnail);
    const missing = new Set<string>();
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
      const fallback = bitmaps.get(thumbnail);
      if (fallback) ctx.drawImage(fallback, left, top, revision.width * zoom, revision.height * zoom);
      const originals: [number, number][] = [];
      let present = 0;
      for (const tile of tiles) {
        const bitmap = bitmaps.get(tile.url);
        if (!bitmap) continue;
        ctx.drawImage(bitmap, left + tile.x * zoom, top + tile.y * zoom, tile.width * zoom, tile.height * zoom);
        present++;
        if (level === revision.max_level) originals.push([tile.col, tile.row]);
      }
      const error = tiles.some(tile => missing.has(tile.url));
      setLoading(!fallback && !present && !error);
      setFailed(error);
      setQuality(level === revision.max_level && present === tiles.length && present > 0 ? 'original' : 'preview');
      onFrame({ generation, failed: error, width, height,
        frame: { revision_id: revision.id, level, zoom, bounds: visible, tiles: originals } });
    }

    function lookup(url: string) {
      const cached = bitmaps.get(url);
      if (cached) { bitmaps.delete(url); bitmaps.set(url, cached); return; }
      fetch(url, { signal: abort.signal, cache: retry ? 'reload' : 'default' })
        .then(response => {
          if (!response.ok) throw new Error(String(response.status));
          return response.blob();
        })
        .then(createImageBitmap)
        .then(bitmap => {
          if (abort.signal.aborted) { bitmap.close(); return; }
          bitmaps.set(url, bitmap);
          for (const [key, image] of bitmaps) {
            if (bitmaps.size <= CACHE_LIMIT) break;
            if (!active.has(key)) { image.close(); bitmaps.delete(key); }
          }
        })
        .catch(() => { if (!abort.signal.aborted) missing.add(url); })
        .finally(() => {
          if (!abort.signal.aborted) {
            cancelAnimationFrame(scheduled);
            scheduled = requestAnimationFrame(paint);
          }
        });
    }
    for (const url of active) lookup(url);
    paint();
    return () => { abort.abort(); cancelAnimationFrame(scheduled); };
  }, [revision, width, height, density, left, top, camera.zoom, generation, onFrame, retry]);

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
