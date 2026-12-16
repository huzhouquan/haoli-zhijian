import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent, Ref } from 'react';
import OpenSeadragon from 'openseadragon';
import { clamp, sampleUrl, SIZE, versionLabel } from './campus';
import type { Bounds, Point, Version } from './campus';
import { Icon } from './icons';
import { previewUrl } from './libraryApi';
import type { Box, Location, Revision } from './libraryApi';

export type Frame = { bounds: Box; zoom: number; originals: ReadonlySet<string> };
export type MapControls = {
  zoomBy: (factor: number) => void; fit: () => void; actualSize: () => void;
  focusOriginal: (target: Bounds) => void; currentFrame: () => Frame | null;
};
type View = { x: number; y: number; width: number; height: number };
type Draft = { start: Point; end: Point };
type MapProps = {
  version: Version;
  controlsRef: Ref<MapControls>;
  selection: Bounds | null;
  zoomTarget: Bounds | null;
  showMarker: boolean;
  showMinimap: boolean;
  drawing: boolean;
  onZoomChange: (percent: number) => void;
  onReady: (ready: boolean) => void;
  onBox: (bounds: Bounds) => void;
  revision?: Revision;
  initialLocation?: Location | null;
  onFrame?: (frame: Frame | null) => void;
  onPosition?: (position: Point, zoom: number) => void;
};

const FULL_VIEW: View = { x: 0, y: 0, width: 1, height: 1 };
const MARGINS = { top: 24, bottom: 24, left: 26, right: 26 };

function normalize(first: Point, last: Point): Bounds {
  const x = Math.floor(Math.min(first.x, last.x));
  const y = Math.floor(Math.min(first.y, last.y));
  return { x, y, width: Math.ceil(Math.max(first.x, last.x)) - x, height: Math.ceil(Math.max(first.y, last.y)) - y };
}

function Minimap({ src, extent, onJump }: { src: string; extent: View; onJump: (point: Point) => void }) {
  function jump(event: MouseEvent<HTMLButtonElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    onJump(event.detail === 0 ? { x: 0.5, y: 0.5 } : {
      x: clamp((event.clientX - box.left) / box.width, 0, 1),
      y: clamp((event.clientY - box.top) / box.height, 0, 1),
    });
  }

  return (
    <aside className="minimap" aria-label="缩略地图">
      <div className="minimap-title"><Icon name="map" size={12} />缩略地图</div>
      <button className="minimap-image" onClick={jump} aria-label="在缩略地图定位">
        <img src={src} alt="" draggable={false} />
        <span style={{ left: `${extent.x * 100}%`, top: `${extent.y * 100}%`, width: `${extent.width * 100}%`, height: `${extent.height * 100}%` }} />
      </button>
    </aside>
  );
}

export function MapViewer({ version, controlsRef, selection, zoomTarget, showMarker, showMinimap, drawing, onZoomChange, onReady, onBox, revision, initialLocation, onFrame, onPosition }: MapProps) {
  const surface = useRef<HTMLDivElement>(null);
  const instance = useRef<OpenSeadragon.Viewer | null>(null);
  const frame = useRef<Frame | null>(null);
  const restore = useRef(initialLocation);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [view, setView] = useState<View>(FULL_VIEW);
  const [draft, setDraft] = useState<Draft | null>(null);
  const gesture = useRef<{ id: number; start: Point } | null>(null);
  const imageWidth = revision?.width ?? SIZE;
  const imageHeight = revision?.height ?? SIZE;
  const aspect = imageHeight / imageWidth;

  useEffect(() => {
    if (!surface.current) return;
    const viewer = OpenSeadragon({
      element: surface.current,
      drawer: 'canvas',
      showNavigationControl: false,
      keyboardNavEnabled: false,
      animationTime: 0.25,
      blendTime: 0,
      minPixelRatio: 0.99,
      minZoomImageRatio: 0.9,
      maxZoomPixelRatio: 3,
      constrainDuringPan: true,
      visibilityRatio: 0.7,
      viewportMargins: MARGINS,
      maxImageCacheCount: 56,
      crossOriginPolicy: false,
    });
    instance.current = viewer;
    let originals = new Set<string>();
    let painted = false;

    function updateView() {
      if (!viewer.isOpen()) return;
      const bounds = viewer.viewport.getBounds(true);
      const x = clamp(bounds.x, 0, 1);
      const y = clamp(bounds.y / aspect, 0, 1);
      setView({ x, y, width: Math.max(0, clamp(bounds.x + bounds.width, 0, 1) - x), height: Math.max(0, clamp((bounds.y + bounds.height) / aspect, 0, 1) - y) });
      onZoomChange(Math.round(viewer.viewport.viewportToImageZoom(viewer.viewport.getZoom(true)) * 100));
    }

    viewer.addHandler('open', () => {
      const initial = restore.current;
      if (initial && initial.revision_id === revision?.id) {
        const viewport = viewer.viewport;
        viewport.zoomTo(viewport.imageToViewportZoom(initial.zoom), undefined, true);
        viewport.panTo(new OpenSeadragon.Point(initial.x / imageWidth, initial.y / imageWidth), true).applyConstraints(true);
      }
    });
    viewer.addHandler('tile-drawn', ({ tile }) => {
      if (revision && tile.level === revision.max_level && tile.loaded && (tile.opacity ?? 1) >= 0.99) {
        originals.add(`${tile.x}:${tile.y}`);
      }
      if (!painted) {
        painted = true;
        setStatus('ready');
        onReady(true);
        updateView();
      }
    });
    function clearFrame() {
      if (!frame.current) return;
      frame.current = null;
      onFrame?.(null);
    }
    viewer.removeAllHandlers('open-failed');
    function fail() { clearFrame(); setStatus('error'); onReady(false); }
    viewer.addHandler('open-failed', fail);
    viewer.addHandler('tile-load-failed', fail);
    viewer.addHandler('animation', updateView);
    viewer.addHandler('after-resize', updateView);
    viewer.addHandler('viewport-change', () => { clearFrame(); updateView(); });
    viewer.addHandler('update-viewport', () => {
      const item = viewer.world.getItemAt(0);
      if (!revision || !item || !painted) return;
      const viewport = viewer.viewport;
      const visible = item.viewportToImageRectangle(viewport.getBounds(true), true);
      const zoom = viewport.viewportToImageZoom(viewport.getZoom(true));
      const round = (value: number) => Math.round(value * 1000) / 1000;
      frame.current = {
        bounds: { x0: round(visible.x), y0: round(visible.y), x1: round(visible.x + visible.width), y1: round(visible.y + visible.height) },
        zoom, originals,
      };
      originals = new Set();
      onFrame?.(frame.current);
      if (onPosition) {
        const point = viewport.getCenter(true);
        onPosition({ x: clamp(point.x * imageWidth, 0, imageWidth), y: clamp(point.y * imageWidth, 0, imageHeight) }, zoom);
      }
    });
    if (revision) {
      const source = new OpenSeadragon.TileSource({
        width: imageWidth, height: imageHeight, tileSize: revision.tile_size, tileOverlap: 0, maxLevel: revision.max_level,
      });
      source.getTileUrl = (level, col, row) => `/api/revisions/${revision.id}/tiles/${level}/${col}/${row}.png`;
      viewer.open({ tileSource: source });
    } else {
      viewer.open({ tileSource: { type: 'image', url: sampleUrl(version), buildPyramid: false } });
    }

    return () => {
      frame.current = null;
      instance.current = null;
      viewer.destroy();
    };
  }, [version, revision, imageWidth, imageHeight, aspect, onReady, onZoomChange, onFrame, onPosition, attempt]);

  useImperativeHandle(controlsRef, () => ({
    zoomBy(factor) { instance.current?.viewport.zoomBy(factor).applyConstraints(); },
    fit() { instance.current?.viewport.goHome().applyConstraints(); },
    actualSize() {
      const viewport = instance.current?.viewport;
      if (viewport) viewport.zoomTo(viewport.imageToViewportZoom(1)).applyConstraints();
    },
    focusOriginal(target) {
      const viewer = instance.current;
      const item = viewer?.world.getItemAt(0);
      if (!viewer || !item) return;
      const viewport = viewer.viewport;
      viewport.zoomTo(viewport.imageToViewportZoom(1), undefined, true);
      viewport.panTo(item.imageToViewportCoordinates(
        target.x + target.width / 2, target.y + target.height / 2,
      ), true).applyConstraints(true);
      viewer.forceRedraw();
    },
    currentFrame() { return frame.current; },
  }), []);

  useEffect(() => {
    const viewer = instance.current;
    const item = viewer?.world.getItemAt(0);
    if (status !== 'ready' || !viewer || !item || !selection || !showMarker) return;
    const outline = document.createElement('div');
    outline.className = 'area-outline';
    outline.setAttribute('aria-hidden', 'true');
    viewer.addOverlay({ element: outline, location: item.imageToViewportRectangle(selection.x, selection.y, selection.width, selection.height), checkResize: false });
    return () => { if (instance.current === viewer) viewer.removeOverlay(outline); };
  }, [selection, showMarker, status]);

  useEffect(() => {
    const viewer = instance.current;
    const item = viewer?.world.getItemAt(0);
    if (status !== 'ready' || !viewer || !item || !zoomTarget) return;
    const { x, y, width, height } = zoomTarget;
    const focusWidth = Math.max(width * 2.25, 430);
    const focusHeight = Math.max(height * 2.1, 345);
    const camera = viewer.viewport;
    const size = camera.getContainerSize();
    const imageZoom = Math.min((size.x - MARGINS.left - MARGINS.right) / focusWidth, (size.y - MARGINS.top - MARGINS.bottom) / focusHeight, 1.5);
    const point = item.imageToViewportCoordinates(x + width / 2, y + height / 2);
    camera.zoomTo(camera.imageToViewportZoom(imageZoom), undefined, true);
    camera.panTo(point, true).applyConstraints(true);
  }, [status, zoomTarget]);

  useEffect(() => {
    if (!drawing) {
      gesture.current = null;
      setDraft(null);
    }
  }, [drawing]);

  function retry() {
    setStatus('loading');
    setAttempt(value => value + 1);
  }

  function jump(point: Point) {
    const viewport = instance.current?.viewport;
    if (!viewport) return;
    const target = new OpenSeadragon.Point(point.x, point.y * aspect);
    if (viewport.getZoom() < viewport.getHomeZoom() * 1.4) viewport.zoomTo(viewport.getHomeZoom() * 1.6);
    viewport.panTo(target).applyConstraints();
  }

  function pointerPosition(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: clamp(event.clientX - box.left, 0, box.width), y: clamp(event.clientY - box.top, 0, box.height) };
  }

  function beginBox(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || gesture.current) return;
    const point = pointerPosition(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { id: event.pointerId, start: point };
    setDraft({ start: point, end: point });
  }

  function moveBox(event: PointerEvent<HTMLDivElement>) {
    if (gesture.current?.id === event.pointerId) setDraft({ start: gesture.current.start, end: pointerPosition(event) });
  }

  function cancelBox() {
    gesture.current = null;
    setDraft(null);
  }

  function finishBox(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current;
    const viewport = instance.current?.viewport;
    if (active?.id !== event.pointerId || !viewport) return;
    const point = pointerPosition(event);
    cancelBox();
    if (Math.hypot(point.x - active.start.x, point.y - active.start.y) < 5) return;
    function imagePoint(position: Point) {
      const image = viewport!.viewerElementToImageCoordinates(new OpenSeadragon.Point(position.x, position.y));
      return { x: clamp(image.x, 0, imageWidth), y: clamp(image.y, 0, imageHeight) };
    }
    const bounds = normalize(imagePoint(active.start), imagePoint(point));
    if (bounds.width > 0 && bounds.height > 0) onBox(bounds);
  }

  const draftBounds = drawing && draft ? normalize(draft.start, draft.end) : null;

  return (
    <section className="map-stage" aria-label={`${versionLabel(version)}图纸画布`}>
      <div className="map-surface" ref={surface} />
      {status === 'ready' && !revision && <span className="sheet-label">RGB PNG</span>}
      {status === 'loading' && <div className="map-feedback" role="status">正在打开{versionLabel(version)}…</div>}
      {status === 'error' && (
        <div className="map-feedback" role="alert">
          <strong>{revision ? '图块未能加载' : '无法打开样例图纸'}</strong>
          <span>请检查本地图纸文件是否齐全。</span>
          <button className="button secondary" onClick={retry}>重新加载</button>
        </div>
      )}
      {drawing && status === 'ready' && (
        <div className="draw-layer" aria-label="拖动框选图纸区域" onPointerDown={beginBox} onPointerMove={moveBox} onPointerUp={finishBox} onPointerCancel={cancelBox} onLostPointerCapture={cancelBox}>
          {draftBounds && <div className="draw-draft" style={{ left: draftBounds.x, top: draftBounds.y, width: draftBounds.width, height: draftBounds.height }} />}
        </div>
      )}
      {showMinimap && status === 'ready' && <Minimap src={revision ? previewUrl(revision.id) : sampleUrl(version)} extent={view} onJump={jump} />}
    </section>
  );
}
