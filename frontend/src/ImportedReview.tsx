import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Bounds, Point } from './campus';
import { Icon } from './icons';
import { ImportPanel } from './Library';
import { previewUrl, request } from './libraryApi';
import type { Album, Area, Box, Location, Revision, Segment } from './libraryApi';
import type { Frame, MapControls } from './MapViewer';
import { CompareDesk } from './CompareDesk';
import { useDrafts } from './useDrafts';
import { HandoffPanel } from './HandoffPanel';
import type { Cell } from './HandoffPanel';
import './comparison.css';

const Viewer = lazy(() => import('./MapViewer').then(module => ({ default: module.MapViewer })));

function bounds(box: Box): Bounds {
  return { x: box.x0, y: box.y0, width: box.x1 - box.x0, height: box.y1 - box.y0 };
}

function originalVisible(frame: Frame | null, segment: Segment | null) {
  if (!frame || !segment || frame.zoom < 0.99 || !frame.originals.has(`${segment.col}:${segment.row}`)) return false;
  const box = frame.bounds;
  return box.x0 <= segment.x0 && box.y0 <= segment.y0 && box.x1 >= segment.x1 && box.y1 >= segment.y1;
}

function Rename({ album, update }: { album: Album; update: (album: Album) => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(album.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      update(await request<Album>(`/albums/${album.id}`, 'PATCH', { name }));
      setEditing(false);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return (
    <div className="album-name">
      <h1 title={album.name}>{album.name}</h1>
      {editing ? <form className="name-form" onSubmit={submit}>
        <label htmlFor="rename-album">图册名称</label><input id="rename-album" value={name} onChange={event => setName(event.target.value)} maxLength={160} autoFocus required />
        <button className="button primary" disabled={busy || !name.trim()}>保存名称</button>
        <button className="button secondary" type="button" disabled={busy} onClick={() => { setEditing(false); setName(album.name); setError(''); }}>取消</button>
      </form> : <button className="button secondary" onClick={() => setEditing(true)}>重命名</button>}
      {error && <p className="library-error" role="alert">{error}</p>}
    </div>
  );
}

export function ImportedAlbum({ id }: { id: string }) {
  const [album, setAlbum] = useState<Album | null>(null);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState<string>();
  const reload = useCallback(() => {
    setError('');
    request<Album>(`/albums/${id}`).then(setAlbum).catch(failure => setError((failure as Error).message));
  }, [id]);
  const afterImport = useCallback(() => { setAdding(false); setChosen(undefined); reload(); }, [reload]);
  useEffect(reload, [reload]);

  if (!album) return (
    <main className="collection">
      {error ? <div className="library-error" role="alert">{error} <button className="button secondary" onClick={reload}>重新加载</button></div> : <p role="status">正在打开图册…</p>}
    </main>
  );

  if (!album.revision) return (
    <main className="collection album-detail">
      <Rename album={album} update={setAlbum} />
      {error && <p className="library-error" role="alert">{error} <button className="button secondary" onClick={reload}>刷新图册</button></p>}
      <ImportPanel album={album} onImported={afterImport} />
    </main>
  );

  const revision = album.revisions.find(draft => draft.id === chosen) ?? album.revision;
  const old = album.revisions.find(draft => draft.number === revision.number - 1);
  return <>
    <div className="edition-bar">
      <label>查看稿次<select value={revision.id} onChange={event => { setChosen(event.target.value); setAdding(false); }}>
        {album.revisions.map(draft => <option key={draft.id} value={draft.id}>{`第 ${draft.number} 稿 · ${draft.filename}`}</option>)}
      </select></label>
      <div className="edition-actions">
        {!adding && <button className="button secondary" onClick={() => document.getElementById('handoff-workflow')?.scrollIntoView({ block: 'start' })}>查看校对交接</button>}
        <button className="button secondary" aria-expanded={adding} onClick={() => setAdding(!adding)}><Icon name={adding ? 'back' : 'plus'} />{adding ? '返回图纸' : '导入新版'}</button>
      </div>
    </div>
    {adding ? <main className="collection album-detail">
      <h1>{album.name}</h1>
      <p>第 {album.revision.number} 稿为对照旧稿。新版须使用同尺寸 RGB8 PNG。</p>
      <ImportPanel key={album.revision.id} album={album} baseId={album.revision.id} onImported={afterImport} />
    </main> : <div className="album-review-scroll" key={revision.id}>
      {old ? <CompareDesk old={old} revision={revision} editable={revision.id === album.revision.id} /> :
        <ReviewDesk album={album} revision={revision} rename={<Rename album={album} update={setAlbum} />} />}
    </div>}
  </>;
}

function useLocationSave(albumId: string, revisionId: string, selectedId: string | null, initial: Location | null) {
  const position = useRef<Location | null>(null);
  const lastView = useRef(initial);
  const pending = useRef<number | undefined>(undefined);
  const inflight = useRef<Promise<void>>(Promise.resolve());
  const selected = useRef(selectedId);

  const flush = useCallback(() => {
    window.clearTimeout(pending.current);
    const next = position.current;
    if (!next) return;
    position.current = null;
    inflight.current = inflight.current.then(async () => {
      await fetch(`/api/albums/${albumId}/location`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next), keepalive: true,
      });
    }).catch(() => {});
  }, [albumId]);

  const save = useCallback((coords: Point, zoom: number) => {
    position.current = { ...coords, zoom, revision_id: revisionId, region_id: selected.current };
    lastView.current = position.current;
    window.clearTimeout(pending.current);
    pending.current = window.setTimeout(flush, 220);
  }, [revisionId, flush]);

  useEffect(() => {
    selected.current = selectedId;
    const last = lastView.current;
    if (last && last.region_id !== selectedId) save(last, last.zoom);
  }, [selectedId, save]);
  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => { window.removeEventListener('pagehide', flush); flush(); };
  }, [flush]);
  return save;
}

function ReviewDesk({ album, revision, rename }: { album: Album; revision: Revision; rename: React.ReactNode }) {
  const [areas, setAreas] = useState<Area[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(album.location?.region_id ?? null);
  const [areaTarget, setAreaTarget] = useState<Bounds | null>(null);
  const [segmentIndex, setSegmentIndex] = useState(0);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [zoom, setZoom] = useState(0);
  const [drawing, setDrawing] = useState(false);
  const [showMinimap, setShowMinimap] = useState(true);
  const [index, setIndex] = useState(true);
  const [inspector, setInspector] = useState(true);
  const [busy, setBusy] = useState(false);
  const notes = useDrafts(`note:${revision.id}`);
  const [message, setMessage] = useState('');
  const [handoffRefresh, setHandoffRefresh] = useState(0);
  const workbench = useRef<HTMLElement>(null);
  const editable = revision.id === album.revision?.id;
  const controls = useRef<MapControls>(null);
  const working = useRef(false);
  const area = areas.find(item => item.id === selectedId) ?? null;
  const segment = area?.segments[segmentIndex] ?? null;
  const saved = area?.annotation?.body ?? '';
  const note = area ? notes.read(area.id) ?? saved : '';
  const onPosition = useLocationSave(album.id, revision.id, selectedId, album.location);
  const activeBounds = useMemo(() => segment ? bounds(segment) : null, [segment]);
  const canConfirm = ready && !showMinimap && originalVisible(frame, segment);

  const loadAreas = useCallback(() => {
    setLoading(true);
    setError('');
    request<Area[]>(`/revisions/${revision.id}/regions`).then(setAreas).catch(failure => setError((failure as Error).message)).finally(() => setLoading(false));
  }, [revision.id]);
  useEffect(loadAreas, [loadAreas]);

  function replace(updated: Area) {
    setAreas(previous => previous.some(item => item.id === updated.id)
      ? previous.map(item => item.id === updated.id ? updated : item)
      : [...previous, updated]);
  }

  async function change(operation: () => Promise<Area>, done: (updated: Area) => void) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try { const updated = await operation(); replace(updated); done(updated); }
    catch (failure) { setError((failure as Error).message); }
    finally { working.current = false; setBusy(false); }
  }

  function choose(item: Area, navigate = true) {
    setSelectedId(item.id);
    setAreaTarget(navigate ? bounds(item) : null);
    setSegmentIndex(0);
    setDrawing(false);
    setMessage('');
  }

  function draw(box: Bounds) {
    setDrawing(false);
    setInspector(true);
    void change(() => request<Area>(`/revisions/${revision.id}/regions`, 'POST', {
      x0: box.x, y0: box.y, x1: box.x + box.width, y1: box.y + box.height,
    }), updated => choose(updated, false));
  }

  function focusSegment(next: Segment) {
    setAreaTarget(null);
    setShowMinimap(false);
    setDrawing(false);
    controls.current?.focusOriginal(bounds(next));
  }

  function openCell(cell: Cell) {
    const [x0, y0, x1, y1] = cell.bounds;
    setInspector(true);
    void change(() => request<Area>(`/revisions/${revision.id}/regions`, 'POST', { x0, y0, x1, y1 }), updated => {
      choose(updated, false);
      focusSegment(updated.segments[0]);
      workbench.current?.scrollIntoView({ block: 'start' });
    });
  }

  function event(action: 'confirm' | 'undo') {
    if (!area || !segment) return;
    const latest = controls.current?.currentFrame() ?? null;
    if (action === 'confirm' && (!ready || showMinimap || drawing || !originalVisible(latest, segment))) return;
    void change(() => request<Area>(`/regions/${area.id}/events`, 'POST', {
      action, col: segment.col, row: segment.row, expected_event: segment.event_id,
      ...(action === 'confirm' && latest ? { view: latest.bounds, zoom: latest.zoom, level: revision.max_level } : {}),
    }), updated => {
      setHandoffRefresh(count => count + 1);
      setMessage(updated.state === 'confirmed' ? '区域已全部确认' : action === 'confirm' ? '当前分段已确认' : '已撤销当前分段');
    });
  }

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable], .handoff-panel')) return;
      if (event.key === 'Escape' && drawing) { setDrawing(false); document.getElementById('draw-imported')?.focus(); }
      const delta = event.key === '[' || event.key === 'ArrowUp' ? -1 : event.key === ']' || event.key === 'ArrowDown' ? 1 : 0;
      const item = delta && areas[areas.findIndex(current => current.id === selectedId) + delta];
      if (item) { event.preventDefault(); choose(item); }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [areas, selectedId, drawing]);

  return <>
    <main className={`desk imported-desk ${index ? '' : 'without-index'} ${inspector ? '' : 'without-review'}`} ref={workbench}>
      <div className="desk-bar" aria-label="图纸工具">
        <div className="desk-context"><button className="icon-button" aria-label={index ? '收起定位栏' : '展开定位栏'} aria-pressed={index} onClick={() => setIndex(!index)}><Icon name="layers" /></button><span className="active-drawing" title={album.name}>{album.name}</span><span className="draft-indicator">第一稿</span></div>
        <div className="desk-actions">
          <div className="zoom-group">
            <button className="icon-button" aria-label="缩小" disabled={!ready} onClick={() => controls.current?.zoomBy(0.8)}><Icon name="minus" /></button>
            <button className="zoom-value" aria-label="原尺寸 100%" disabled={!ready} onClick={() => { setAreaTarget(null); controls.current?.actualSize(); }}>{ready ? `${zoom}%` : '—'}</button>
            <button className="icon-button" aria-label="放大" disabled={!ready} onClick={() => controls.current?.zoomBy(1.25)}><Icon name="plus" /></button>
          </div>
          <button className="tool-button" disabled={!ready} onClick={() => { setAreaTarget(null); controls.current?.fit(); }}><Icon name="fit" />适屏</button>
          <button id="draw-imported" className="tool-button" disabled={!editable || !ready || busy} aria-pressed={drawing} onClick={() => setDrawing(!drawing)}><Icon name="frame" />框选</button>
          <button className="icon-button" aria-label="显示缩略地图" aria-pressed={showMinimap} onClick={() => setShowMinimap(!showMinimap)}><Icon name="map" /></button>
        </div>
        <div className="desk-end"><button className="tool-button" aria-pressed={inspector} onClick={() => setInspector(!inspector)}><Icon name="panel" />批注</button></div>
      </div>
      <aside className="index panel" aria-label="图册与待校区域" hidden={!index}>
        <div className="index-top">{rename}<span className="filename" title={revision.filename}>{revision.filename}</span></div>
        <div className="list-heading"><h2>核对区域</h2><span>{areas.filter(item => item.state === 'pending').length} 个待校</span></div>
        {loading && <p className="side-hint" role="status">正在读取区域…</p>}
        {!loading && !areas.length && <p className="side-hint">使用「框选」圈出需要核对的内容。</p>}
        <ul className="region-list">{areas.map(item => <li key={item.id}><button className="region-button imported-region" aria-current={item.id === selectedId ? 'true' : undefined} onClick={() => choose(item)}>
          <Icon name={item.state === 'confirmed' ? 'check' : 'frame'} /><span className="region-text"><strong>{item.label}</strong><small>{item.state === 'confirmed' ? '已确认' : `${item.segments.filter(part => part.confirmed).length}/${item.segments.length} 段已确认`}</small></span>
        </button></li>)}</ul>
        <img className="imported-preview" src={previewUrl(revision.id)} alt="第一稿预览" />
      </aside>
      <div className="drawing-area">
        <Suspense fallback={<div className="map-stage"><p className="map-feedback" role="status">正在加载图纸查看器…</p></div>}>
          <Viewer version={1} revision={revision} controlsRef={controls} selection={activeBounds} zoomTarget={areaTarget}
            showMarker showMinimap={showMinimap} drawing={drawing} initialLocation={album.location}
            onZoomChange={setZoom} onReady={setReady} onBox={draw} onFrame={setFrame} onPosition={onPosition} />
        </Suspense>
        <footer className="drawing-footer"><span><strong>{revision.width} × {revision.height}</strong> px · {frame?.originals.size && frame.zoom >= 0.99 ? '原图层' : '预览层'}</span><span className="drawing-instructions">{drawing ? '拖动框选 · Esc 退出' : '拖动平移 · 滚轮缩放'}</span></footer>
      </div>
      <aside className="inspector panel" aria-label="批注与核对" hidden={!inspector}>
        <div className="inspector-head"><h2>核对记录</h2>{area && <span className="kind-tag">{area.state === 'confirmed' ? '已确认' : '待校'}</span>}</div>
        <div className="inspector-content">
          {error && <p className="library-error" role="alert">{error} <button className="button secondary" onClick={loadAreas}>刷新记录</button></p>}
          {!area || !segment ? <p className="side-hint">选择一个区域以批注或逐段确认。</p> : <>
            <section className="selected-info"><h3>{area.label}</h3><p className="coordinates">({area.x0}, {area.y0}) → ({area.x1}, {area.y1}) px</p></section>
            <section className="segment-section" aria-label="分段核对">
              <label htmlFor="review-segment">分段</label>
              <select id="review-segment" value={segmentIndex} onChange={event => {
                const next = Number(event.target.value);
                setSegmentIndex(next);
                setMessage('');
                focusSegment(area.segments[next]);
              }}>{area.segments.map((piece, i) => <option key={`${piece.col}:${piece.row}`} value={i}>第 {i + 1} / {area.segments.length} 段 · {piece.confirmed ? '已确认' : '待校'}</option>)}</select>
              <button className="button secondary" disabled={!ready} onClick={() => focusSegment(segment)}><Icon name="fit" />按原尺寸核对</button>
              <p className="segment-readiness">{canConfirm ? '当前分段原图已完整呈现' : '请按原尺寸完整查看当前分段'}</p>
              {editable && (segment.confirmed ? <button className="button secondary" disabled={busy} onClick={() => event('undo')}>撤销当前分段确认</button>
                : <button className="button primary" disabled={!canConfirm || busy || drawing} onClick={() => event('confirm')}>确认当前分段</button>)}
            </section>
            <section className="note-section"><label htmlFor="imported-note"><Icon name="note" />批注</label>
              <textarea id="imported-note" value={note} readOnly={!editable || busy} rows={4} maxLength={4000} onChange={event => {
                notes.write(area.id, event.target.value === saved ? null : event.target.value);
                setMessage('');
              }} />
              {notes.warning && <p role="alert">无法暂存草稿，请先保存批注再离开。</p>}
              <div className="note-footer"><span role="status">{message || (note !== saved ? '有未保存修改' : '')}</span>
                <button className="button primary" disabled={!editable || busy || note === saved} onClick={() => void change(
                  () => request<Area>(`/regions/${area.id}/annotation`, 'PUT', { body: note }), () => {
                    notes.write(area.id, null); setMessage('批注已保存');
                  },
                )}>保存批注</button>
              </div>
            </section>
          </>}
        </div>
      </aside>
    </main>
    <HandoffPanel revision={revision} refresh={handoffRefresh} onOpenCell={openCell} onIssuesChange={loadAreas} />
  </>;
}
