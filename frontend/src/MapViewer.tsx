import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent, Ref } from 'react';
import OpenSeadragon from 'openseadragon';
import { clamp, sampleUrl, SIZE, versionLabel } from './campus';
import type { Bounds, Point, Version } from './campus';
import { Icon } from './icons';

export type MapControls = { zoomBy: (factor: number) => void; fit: () => void; actualSize: () => void };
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
};

const FULL_VIEW: View = { x: 0, y: 0, width: 1, height: 1 };
const MARGINS = { top: 24, bottom: 24, left: 26, right: 26 };

function normalize(first: Point, last: Point): Bounds {
  const x = Math.floor(Math.min(first.x, last.x));
  const y = Math.floor(Math.min(first.y, last.y));
  return { x, y, width: Math.ceil(Math.max(first.x, last.x)) - x, height: Math.ceil(Math.max(first.y, last.y)) - y };
}

function Minimap({ version, extent, onJump }: { version: Version; extent: View; onJump: (point: Point) => void }) {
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
        <img src={sampleUrl(version)} alt="" draggable={false} />
        <span style={{ left: `${extent.x * 100}%`, top: `${extent.y * 100}%`, width: `${extent.width * 100}%`, height: `${extent.height * 100}%` }} />
      </button>
    </aside>
  );
}

export function MapViewer({ version, controlsRef, selection, zoomTarget, showMarker, showMinimap, drawing, onZoomChange, onReady, onBox }: MapProps) {
  const surface = useRef<HTMLDivElement>(null);
  const instance = useRef<OpenSeadragon.Viewer | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [view, setView] = useState<View>(FULL_VIEW);
  const [draft, setDraft] = useState<Draft | null>(null);
  const gesture = useRef<{ id: number; start: Point } | null>(null);

  useEffect(() => {
    if (!surface.current) return;
    const viewer = OpenSeadragon({
      element: surface.current,
      drawer: 'canvas',
      showNavigationControl: false,
      keyboardNavEnabled: false,
      animationTime: 0.25,
      minZoomImageRatio: 0.9,
      maxZoomPixelRatio: 3,
      constrainDuringPan: true,
      visibilityRatio: 0.7,
      viewportMargins: MARGINS,
      crossOriginPolicy: false,
    });
    instance.current = viewer;

    function updateView() {
      if (!viewer.isOpen()) return;
      const bounds = viewer.viewport.getBounds(true);
      const x = clamp(bounds.x, 0, 1);
      const y = clamp(bounds.y, 0, 1);
      setView({ x, y, width: Math.max(0, clamp(bounds.x + bounds.width, 0, 1) - x), height: Math.max(0, clamp(bounds.y + bounds.height, 0, 1) - y) });
      onZoomChange(Math.round(viewer.viewport.viewportToImageZoom(viewer.viewport.getZoom(true)) * 100));
    }

    viewer.addHandler('open', () => {
      // Completion is reported once the actual local image has been painted.
      viewer.addOnceHandler('tile-drawn', () => {
        setStatus('ready');
        onReady(true);
        updateView();
      });
    });
    viewer.removeAllHandlers('open-failed');
    viewer.addHandler('open-failed', () => { setStatus('error'); onReady(false); });
    viewer.addHandler('tile-load-failed', () => { setStatus('error'); onReady(false); });
    viewer.addHandler('animation', updateView);
    viewer.addHandler('after-resize', updateView);
    viewer.addHandler('viewport-change', updateView);
    viewer.open({ tileSource: { type: 'image', url: sampleUrl(version), buildPyramid: false } });

    return () => {
      instance.current = null;
      viewer.destroy();
    };
  }, [version, onReady, onZoomChange]);

  useImperativeHandle(controlsRef, () => ({
    zoomBy(factor) { instance.current?.viewport.zoomBy(factor).applyConstraints(); },
    fit() { instance.current?.viewport.goHome().applyConstraints(); },
    actualSize() {
      const viewport = instance.current?.viewport;
      if (viewport) viewport.zoomTo(viewport.imageToViewportZoom(1)).applyConstraints();
    },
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
    instance.current?.open({ tileSource: { type: 'image', url: sampleUrl(version), buildPyramid: false } });
  }

  function jump(point: Point) {
    const viewport = instance.current?.viewport;
    if (!viewport) return;
    const target = new OpenSeadragon.Point(point.x, point.y);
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
      return { x: clamp(image.x, 0, SIZE), y: clamp(image.y, 0, SIZE) };
    }
    const bounds = normalize(imagePoint(active.start), imagePoint(point));
    if (bounds.width > 0 && bounds.height > 0) onBox(bounds);
  }

  const draftBounds = drawing && draft ? normalize(draft.start, draft.end) : null;

  return (
    <section className="map-stage" aria-label={`${versionLabel(version)}图纸画布`}>
      <div className="map-surface" ref={surface} />
      {status === 'ready' && <span className="sheet-label">RGB PNG</span>}
      {status === 'loading' && <div className="map-feedback" role="status">正在打开{versionLabel(version)}…</div>}
      {status === 'error' && (
        <div className="map-feedback" role="alert">
          <strong>无法打开样例图纸</strong>
          <span>请检查本地图纸文件是否齐全。</span>
          <button className="button secondary" onClick={retry}>重新加载</button>
        </div>
      )}
      {drawing && status === 'ready' && (
        <div className="draw-layer" aria-label="拖动框选图纸区域" onPointerDown={beginBox} onPointerMove={moveBox} onPointerUp={finishBox} onPointerCancel={cancelBox} onLostPointerCapture={cancelBox}>
          {draftBounds && <div className="draw-draft" style={{ left: draftBounds.x, top: draftBounds.y, width: draftBounds.width, height: draftBounds.height }} />}
        </div>
      )}
      {showMinimap && status === 'ready' && <Minimap version={version} extent={view} onJump={jump} />}
    </section>
  );
}
