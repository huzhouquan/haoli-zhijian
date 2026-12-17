import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { ComparisonCanvas } from './ComparisonCanvas';
import type { Camera, Painted } from './ComparisonCanvas';
import { HandoffPanel } from './HandoffPanel';
import type { Cell } from './HandoffPanel';
import { Icon } from './icons';
import { request } from './libraryApi';
import type { Box, Revision } from './libraryApi';
import { PairTileLoader } from './tileLoader';
import type { Strategy } from './tileLoader';

type Kind = 'pixel' | 'neighbor' | 'association' | 'full';
type Item = { id: string; kind: Kind; title: string; bounds: [number, number, number, number]; pixels: number | null };
type Piece = Box & { col: number; row: number };
export type ProbeStop = { id: number; target: Box; started: number };
export type ProbeResult = { id: number; status: 'ready' | 'failed'; left_ms: number | null; right_ms: number | null;
  pixel_signatures: string[] };
type Probe = { stop: ProbeStop | null; result: (value: ProbeResult) => void; session: (id: string) => void };
type ActiveProbe = { id: number; target: Piece; generation: number; started: number;
  left_ms: number | null; right_ms: number | null };
type Compared = {
  old_id: string; new_id: string; version: string | null; state: 'unverified' | 'aligned' | 'full';
  reason: string; changed_tiles: [number, number][]; items: Item[]; confirmed: { id: number; item: string; col: number; row: number }[];
};
type Mode = 'split' | 'wipe';
const FILTERS: { id: 'all' | Kind; text: string }[] = [
  { id: 'all', text: '全部位置' }, { id: 'pixel', text: '像素变化' }, { id: 'neighbor', text: '邻域提醒' },
  { id: 'association', text: '关联提醒' }, { id: 'full', text: '全量复核' },
];
const PART = 256;

function itemBox(item: Item): Box {
  return { x0: item.bounds[0], y0: item.bounds[1], x1: item.bounds[2], y1: item.bounds[3] };
}

function segments(item: Item | undefined): Piece[] {
  if (!item) return [];
  const [left, top, right, bottom] = item.bounds;
  const boxes: Piece[] = [];
  for (let row = Math.floor(top / PART); row < Math.ceil(bottom / PART); row++) {
    for (let col = Math.floor(left / PART); col < Math.ceil(right / PART); col++) {
      boxes.push({ col, row, x0: Math.max(left, col * PART), y0: Math.max(top, row * PART),
        x1: Math.min(right, (col + 1) * PART), y1: Math.min(bottom, (row + 1) * PART) });
    }
  }
  return boxes;
}

function containsFrame(paint: Painted | null, generation: number, revision: Revision, piece: Piece) {
  if (!paint || paint.generation !== generation || paint.failed) return '等待原图';
  const { frame } = paint;
  if (frame.revision_id !== revision.id || frame.level !== revision.max_level || frame.zoom < 0.99) return '仍在预览层';
  const view = frame.bounds;
  if (view.x0 > piece.x0 || view.y0 > piece.y0 || view.x1 < piece.x1 || view.y1 < piece.y1) return '未完整呈现该段';
  const col = Math.floor(piece.x0 / revision.tile_size);
  const row = Math.floor(piece.y0 / revision.tile_size);
  return frame.tiles.some(([x, y]) => col === x && row === y) ? '原图已呈现' : '等待原图';
}

function equalPaint(previous: Painted | null, next: Painted | null) {
  if (!previous || !next) return previous === next;
  return previous.generation === next.generation && previous.failed === next.failed
    && previous.frame.level === next.frame.level
    && previous.frame.tiles.length === next.frame.tiles.length
    && previous.frame.tiles.every(([x, y], i) => x === next.frame.tiles[i][0] && y === next.frame.tiles[i][1]);
}

function samePane(paint: Painted | null, pane: Element | null | undefined) {
  if (!paint || !pane) return false;
  const bounds = pane.getBoundingClientRect();
  return Math.abs(bounds.width - paint.width) < 0.25 && Math.abs(bounds.height - paint.height) < 0.25;
}

function pixelSignature(pane: Element | null | undefined, piece: Piece) {
  const canvas = pane?.querySelector('canvas');
  const context = canvas?.getContext('2d');
  const width = pane?.getBoundingClientRect().width ?? 0;
  if (!canvas || !context || width <= 0) return '';
  const density = window.devicePixelRatio || 1;
  // The inset avoids sampling the neighboring tile at fractional canvas CSS boundaries.
  const span = (length: number) => Math.max(1, Math.floor((length - Math.min(6, Math.floor(length / 2))) * density));
  const w = span(piece.x1 - piece.x0);
  const h = span(piece.y1 - piece.y0);
  const bytes = context.getImageData(Math.round((canvas.width - w) / 2), Math.round((canvas.height - h) / 2), w, h).data;
  let hash = 2166136261;
  for (let index = 0; index < bytes.length; index++) hash = Math.imul(hash ^ bytes[index], 16777619);
  return (hash >>> 0).toString(16);
}

export function CompareDesk({ old, revision, editable, strategy = 'C', probe }: {
  old: Revision; revision: Revision; editable: boolean; strategy?: Strategy; probe?: Probe;
}) {
  const endpoint = `/comparisons/${revision.id}`;
  const [comparison, setComparison] = useState<Compared | null>(null);
  const comparisonRef = useRef<Compared | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [camera, setCamera] = useState<Camera>({ x: revision.width / 2, y: revision.height / 2, zoom: 0.25 });
  const cameraRef = useRef(camera);
  const [mode, setMode] = useState<Mode>('split');
  const [wipe, setWipe] = useState(50);
  const [showOutline, setShowOutline] = useState(true);
  const [showList, setShowList] = useState(true);
  const [showReview, setShowReview] = useState(true);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['id']>('all');
  const [selectedId, setSelectedId] = useState<string>();
  const [selectedGrid, setSelectedGrid] = useState<Item>();
  const [handoffRefresh, setHandoffRefresh] = useState(0);
  const workbench = useRef<HTMLElement>(null);
  const isolated = Boolean(probe);
  const loader = useMemo(() => new PairTileLoader(strategy, isolated), [strategy, isolated]);
  const [probeEpoch, setProbeEpoch] = useState(0);
  const activeProbe = useRef<ActiveProbe | null>(null);
  const probeCallbacks = useRef(probe);
  probeCallbacks.current = probe;
  useEffect(() => {
    probeCallbacks.current?.session(loader.id);
    return () => loader.close();
  }, [loader]);
  const [part, setPart] = useState(0);
  const [retry, setRetry] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const session = useRef(crypto.randomUUID());
  const live = useRef(true);
  const issued = useRef<number | null>(null);
  const epoch = useRef(1);
  const [generation, setGeneration] = useState(1);
  const [leftFrame, setLeftFrame] = useState<Painted | null>(null);
  const [rightFrame, setRightFrame] = useState<Painted | null>(null);
  const leftRef = useRef<Painted | null>(null);
  const rightRef = useRef<Painted | null>(null);
  const operating = useRef(false);

  const selected = selectedGrid?.id === selectedId ? selectedGrid : comparison?.items.find(entry => entry.id === selectedId);
  const boxes = segments(selected);
  const piece = boxes[part];
  const visible = (comparison?.items ?? []).filter(entry => filter === 'all' || entry.kind === filter);
  const selectedIndex = visible.findIndex(entry => entry.id === selected?.id);
  const entryDone = piece && comparison?.confirmed.find(value =>
    value.item === selectedId && value.col === piece.col && value.row === piece.row);
  const leftStatus = !piece ? '未选择分段' : leftFrame?.failed ? '图块缺失' : containsFrame(leftFrame, generation, old, piece);
  const rightStatus = !piece ? '未选择分段' : rightFrame?.failed ? '图块缺失' : containsFrame(rightFrame, generation, revision, piece);
  const canConfirm = mode === 'split' && leftStatus === '原图已呈现' && rightStatus === '原图已呈现';

  const invalidate = useCallback(() => {
    epoch.current++;
    leftRef.current = rightRef.current = null;
    if (live.current) {
      setGeneration(epoch.current);
      setLeftFrame(null);
      setRightFrame(null);
    }
    const version = comparisonRef.current?.version;
    if (version && issued.current !== null) {
      issued.current = null;
      void fetch(`/api${endpoint}/view`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
        body: JSON.stringify({ session: session.current, generation: epoch.current, old_id: old.id, version, mode: 'split' }),
      }).catch(() => {});
    }
  }, [endpoint, old.id]);

  const measure = useCallback((side: 'left' | 'right', frame: Painted, draft: Revision) => {
    const check = activeProbe.current;
    if (!check || check.generation !== frame.generation) return;
    if (frame.failed) {
      activeProbe.current = null;
      probeCallbacks.current?.result({ id: check.id, status: 'failed', left_ms: check.left_ms,
        right_ms: check.right_ms, pixel_signatures: [] });
      return;
    }
    if (containsFrame(frame, check.generation, draft, check.target) !== '原图已呈现') return;
    const key = side === 'left' ? 'left_ms' : 'right_ms';
    check[key] ??= performance.now() - check.started;
    if (check.left_ms === null || check.right_ms === null) return;
    activeProbe.current = null;
    const pixel_signatures = ['left', 'right'].map(name => pixelSignature(
      viewport.current?.querySelector(`.pair-${name}`), check.target));
    probeCallbacks.current?.result({ id: check.id, status: 'ready', left_ms: check.left_ms,
      right_ms: check.right_ms, pixel_signatures });
  }, []);

  const onLeft = useCallback((frame: Painted | null) => {
    if (frame && frame.generation !== epoch.current) return;
    leftRef.current = frame;
    setLeftFrame(previous => equalPaint(previous, frame) ? previous : frame);
    if (frame) measure('left', frame, old);
  }, [measure, old]);
  const onRight = useCallback((frame: Painted | null) => {
    if (frame && frame.generation !== epoch.current) return;
    rightRef.current = frame;
    setRightFrame(previous => equalPaint(previous, frame) ? previous : frame);
    if (frame) measure('right', frame, revision);
  }, [measure, revision]);

  const move = useCallback((next: Camera) => {
    invalidate();
    const bounded = {
      x: Math.max(0, Math.min(revision.width, next.x)),
      y: Math.max(0, Math.min(revision.height, next.y)),
      zoom: Math.max(0.001, Math.min(4, next.zoom)),
    };
    cameraRef.current = bounded;
    setCamera(bounded);
  }, [invalidate, revision.width, revision.height]);

  useEffect(() => {
    const stop = probe?.stop;
    if (!stop) { activeProbe.current = null; return; }
    const t = stop.target;
    activeProbe.current = { id: stop.id, target: { ...t, col: Math.floor(t.x0 / PART), row: Math.floor(t.y0 / PART) },
      generation: epoch.current + 1, started: stop.started, left_ms: null, right_ms: null };
    move({ x: (t.x0 + t.x1) / 2, y: (t.y0 + t.y1) / 2, zoom: 1 });
    setProbeEpoch(epoch.current);
  }, [move, probe?.stop]);

  const fit = useCallback(() => {
    const panes = viewport.current?.querySelectorAll('.pair-pane');
    const w = Math.min(...Array.from(panes ?? [], pane => pane.getBoundingClientRect().width));
    const h = viewport.current?.clientHeight ?? 0;
    if (!Number.isFinite(w) || w <= 28 || h <= 40) return;
    move({ x: revision.width / 2, y: revision.height / 2,
      zoom: Math.min((w - 28) / revision.width, (h - 40) / revision.height, 1) });
  }, [move, revision.height, revision.width]);

  const fitDone = useRef(false);
  const resize = useCallback(() => {
    invalidate();
    if (!fitDone.current && viewport.current?.clientHeight) {
      fitDone.current = true;
      fit();
    }
  }, [fit, invalidate]);

  const load = useCallback(() => {
    setError('');
    request<Compared>(endpoint).then(value => {
      if (!live.current) return;
      comparisonRef.current = value;
      setComparison(value);
    }).catch(failure => { if (live.current) setError((failure as Error).message); });
  }, [endpoint]);

  useEffect(() => {
    live.current = true;
    load();
    return () => { live.current = false; invalidate(); };
  }, [invalidate, load]);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    function wheel(event: WheelEvent) {
      if (!(event.target instanceof Element)) return;
      const pane = event.target.closest('.pair-pane');
      if (!pane || event.target.closest('button, input')) return;
      event.preventDefault();
      const point = pane.getBoundingClientRect();
      const dx = event.clientX - point.left - point.width / 2;
      const dy = event.clientY - point.top - point.height / 2;
      const previous = cameraRef.current;
      const zoom = Math.max(0.001, Math.min(4, previous.zoom * Math.exp(-event.deltaY * 0.002)));
      move({ zoom, x: previous.x + dx / previous.zoom - dx / zoom, y: previous.y + dy / previous.zoom - dy / zoom });
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [move]);

  function beginDrag(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !(event.target instanceof Element) || event.target.closest('button, input')) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }
  function drag(event: PointerEvent<HTMLDivElement>) {
    const last = pointer.current;
    if (!last || last.id !== event.pointerId) return;
    const { x, y, zoom } = cameraRef.current;
    move({ zoom, x: x - (event.clientX - last.x) / zoom, y: y - (event.clientY - last.y) / zoom });
    pointer.current = { id: last.id, x: event.clientX, y: event.clientY };
  }

  function dragWipe(event: PointerEvent<HTMLDivElement>) {
    const box = viewport.current?.getBoundingClientRect();
    if (box?.width) setWipe(Math.round(Math.min(100, Math.max(0, (event.clientX - box.left) * 100 / box.width))));
  }

  function choose(entry: Item) {
    setSelectedId(entry.id);
    setPart(0);
    setMessage('');
    const [x0, y0, x1, y1] = entry.bounds;
    move({ x: (x0 + x1) / 2, y: (y0 + y1) / 2,
      zoom: Math.min(0.85, 340 / Math.max(200, x1 - x0, y1 - y0)) });
  }

  useEffect(() => {
    function jump(event: KeyboardEvent) {
      if (probe) return;
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
          (event.target instanceof Element && event.target.closest('input, select, textarea, [contenteditable], .handoff-panel'))) return;
      const delta = event.key === '[' || event.key === 'ArrowUp' ? -1 : event.key === ']' || event.key === 'ArrowDown' ? 1 : 0;
      const target = delta && visible[selectedIndex + delta];
      if (target) { event.preventDefault(); choose(target); }
    }
    window.addEventListener('keydown', jump);
    return () => window.removeEventListener('keydown', jump);
  });

  function original(segment: Piece) {
    setMode('split');
    move({ zoom: 1, x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 });
  }

  function openCell(cell: Cell) {
    const entry: Item = { id: cell.id, title: `校对格 ${cell.col}, ${cell.row}`, bounds: cell.bounds, kind: 'full', pixels: null };
    setSelectedGrid(entry);
    setShowReview(true);
    choose(entry);
    original(segments(entry)[0]);
    workbench.current?.scrollIntoView({ block: 'start' });
  }

  async function align(decision: 'aligned' | 'full' | 'shifted') {
    if (operating.current) return;
    operating.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    invalidate();
    try {
      const value = await request<Compared>(`${endpoint}/alignment`, 'POST', { old_id: old.id, decision });
      if (!live.current) return;
      comparisonRef.current = value;
      setComparison(value);
      setHandoffRefresh(count => count + 1);
      setFilter(value.state === 'aligned' && value.changed_tiles.length ? 'pixel' : 'all');
      if (value.items.length) choose(value.items[0]);
      else setSelectedId(undefined);
    } catch (failure) { if (live.current) setError((failure as Error).message); }
    finally { operating.current = false; if (live.current) setBusy(false); }
  }

  async function confirm(action: 'confirm' | 'undo') {
    if (!selected || !piece || !comparison?.version || operating.current) return;
    const left = leftRef.current;
    const right = rightRef.current;
    if (action === 'confirm' && (mode !== 'split' ||
      !samePane(left, viewport.current?.querySelector('.pair-left')) ||
      !samePane(right, viewport.current?.querySelector('.pair-right')) ||
      containsFrame(left, generation, old, piece) !== '原图已呈现' ||
      containsFrame(right, generation, revision, piece) !== '原图已呈现')) return;
    const viewGeneration = ++epoch.current;
    operating.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const common = { session: session.current, generation: viewGeneration, old_id: old.id, version: comparison.version,
        item: selected.id, col: piece.col, row: piece.row };
      let evidence_id: string | null = null;
      if (action === 'confirm') {
        issued.current = viewGeneration;
        const receipt = await request<{ evidence_id: string }>(`${endpoint}/view`, 'POST',
          { ...common, mode, left: left?.frame, right: right?.frame });
        if (!live.current || epoch.current !== viewGeneration) return;
        evidence_id = receipt.evidence_id;
      }
      const value = await request<Compared>(`${endpoint}/events`, 'POST', { ...common, evidence_id, action,
        expected_event: action === 'undo' ? entryDone?.id : undefined });
      if (live.current) setHandoffRefresh(count => count + 1);
      if (!live.current || epoch.current !== viewGeneration) return;
      comparisonRef.current = value;
      setComparison(value);
      setMessage(action === 'confirm' ? '已确认当前分段' : '已撤销当前分段');
    } catch (failure) {
      if (live.current && epoch.current === viewGeneration) setError((failure as Error).message);
    } finally {
      operating.current = false;
      if (live.current) {
        setBusy(false);
        invalidate();
      }
    }
  }

  const mark = selected && showOutline ? itemBox(selected) : undefined;
  const outlines = useMemo(() => (showOutline ? comparison?.items ?? [] : [])
    .filter(item => item.kind === 'pixel' && item.id !== selectedId).map(itemBox), [comparison, selectedId, showOutline]);
  const retryTiles = () => { invalidate(); setRetry(value => value + 1); };
  return <>
    <section className="compare-workbench" aria-label="双稿对照" ref={workbench}>
      <div className="pair-toolbar">
        <div className="pair-actions">
          <button className="tool-button" aria-pressed={showList} onClick={() => setShowList(!showList)}><Icon name="layers" />定位列表</button>
          <button className="tool-button" aria-pressed={mode === 'split'} onClick={() => { invalidate(); setMode('split'); }}>并排</button>
          <button className="tool-button" aria-pressed={mode === 'wipe'} onClick={() => { invalidate(); setMode('wipe'); }}>叠看</button>
          <button className="tool-button" aria-pressed={showOutline} onClick={() => setShowOutline(!showOutline)}><Icon name="marker" />差异轮廓</button>
        </div>
        {mode === 'wipe' && <label className="pair-slider">分隔线<input type="range" min={0} max={100} value={wipe} onChange={event => setWipe(Number(event.target.value))} /></label>}
        <div className="pair-actions">
          <button className="tool-button" aria-label="缩小对照" onClick={() => move({ ...camera, zoom: camera.zoom / 1.25 })}><Icon name="minus" /></button>
          <button className="tool-button pair-zoom" aria-label="原尺寸 100%" onClick={() => move({ ...camera, zoom: 1 })}>{Math.round(camera.zoom * 100)}%</button>
          <button className="tool-button" aria-label="放大对照" onClick={() => move({ ...camera, zoom: camera.zoom * 1.25 })}><Icon name="plus" /></button>
          <button className="tool-button" onClick={fit}><Icon name="fit" />适屏</button>
          <button className="tool-button" aria-pressed={showReview} onClick={() => setShowReview(!showReview)}><Icon name="panel" />复核</button>
        </div>
      </div>
      <div className={`pair-grid ${showList ? '' : 'pair-no-list'} ${showReview ? '' : 'pair-no-review'}`}>
        <aside className="pair-list panel" hidden={!showList} aria-label="差异定位列表">
          <div className="list-heading"><h2>差异与待校</h2><span>{comparison?.changed_tiles.length ?? 0} 个变化格</span></div>
          <label className="pair-filter">筛选位置<select value={filter} onChange={event => setFilter(event.target.value as typeof filter)}>
            {FILTERS.filter(value => value.id !== 'full' || comparison?.state === 'full').map(value => <option key={value.id} value={value.id}>{value.text}</option>)}
          </select></label>
          <ul className="region-list">{visible.map((entry, index) => <li key={entry.id}><button className="region-button imported-region" aria-current={entry.id === selectedId ? 'true' : undefined} onClick={() => choose(entry)}>
            <span className="region-text"><strong>{entry.title} {index + 1}</strong><small>{entry.bounds[0]}, {entry.bounds[1]} px{entry.pixels !== null ? ` · ${entry.pixels} px 变化` : ''}</small></span>
          </button></li>)}</ul>
          {comparison?.state === 'aligned' && !visible.length && <p className="side-hint">此筛选下没有位置。</p>}
          <div className="index-footer"><button className="button secondary" disabled={selectedIndex < 1} onClick={() => choose(visible[selectedIndex - 1])}>上一处</button><button className="button secondary" disabled={selectedIndex + 1 >= visible.length} onClick={() => choose(visible[selectedIndex + 1])}>下一处</button></div>
        </aside>
        <div className="pair-drawing">
          <div className="pair-draft-titles"><span title={old.filename}>稿 {old.number} · {old.filename}</span><span title={revision.filename}>稿 {revision.number} · {revision.filename}</span></div>
          <div className={`pair-pictures pair-mode-${mode}`} ref={viewport} onPointerDown={beginDrag} onPointerMove={drag}
            onPointerUp={() => { pointer.current = null; }} onPointerCancel={() => { pointer.current = null; }}>
            <ComparisonCanvas revision={old} camera={camera} generation={generation} mark={mark} selected={showOutline ? piece : undefined} outlines={outlines} side="left" onFrame={onLeft} onResize={resize} retry={retry} onRetry={retryTiles} loader={loader} enabled={!probe || Boolean(probe.stop) && probeEpoch === generation} />
            <div className="right-wrap" style={mode === 'wipe' ? { clipPath: `inset(0 0 0 ${wipe}%)` } : undefined}>
              <ComparisonCanvas revision={revision} camera={camera} generation={generation} mark={mark} selected={showOutline ? piece : undefined} outlines={outlines} side="right" onFrame={onRight} onResize={resize} retry={retry} onRetry={retryTiles} loader={loader} enabled={!probe || Boolean(probe.stop) && probeEpoch === generation} />
            </div>
            {mode === 'wipe' && <div className="pair-divider" aria-hidden="true" style={{ left: `${wipe}%` }}
              onPointerDown={event => {
                if (event.button !== 0) return;
                event.stopPropagation();
                event.currentTarget.setPointerCapture(event.pointerId);
                dragWipe(event);
              }}
              onPointerMove={event => {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) { event.stopPropagation(); dragWipe(event); }
              }} />}
          </div>
          <footer className="drawing-footer"><span>{revision.width} × {revision.height} px</span><span>拖动平移 · 滚轮缩放</span></footer>
        </div>
        <aside className="pair-review panel" hidden={!showReview} aria-label="对照复核">
          <div className="inspector-head"><h2>对照复核</h2></div>
          <div className="inspector-content">
            {error && <p className="library-error" role="alert">{error} {!comparison && <button className="button secondary" onClick={load}>重新加载</button>}</p>}
            {comparison && <p className="pair-reason" role="status">{comparison.reason}</p>}
            {editable && comparison?.state === 'unverified' && <div className="align-actions">
              <p>先并排查看至少两处相距较远的固定标记，核对原点、比例和方向。</p>
              <button className="button primary" disabled={busy} onClick={() => void align('aligned')}>我已核对，两稿同坐标</button>
              <button className="button secondary" disabled={busy} onClick={() => void align('shifted')}>存在整体偏移</button>
            </div>}
            {editable && comparison && comparison.state !== 'full' && <button className="button secondary" disabled={busy} onClick={() => void align('full')}>转为全量重审</button>}
            {busy && !selected && <p role="status">正在生成复核清单…</p>}
            {selected && piece && <>
              <h3>{selected.title}</h3>
              <p className="coordinates">{selected.bounds.join(', ')} px</p>
              <div className="segment-section">
                <label htmlFor="compare-segment">当前分段</label>
                <select id="compare-segment" value={part} onChange={event => {
                  const next = Number(event.target.value);
                  setPart(next); setMessage(''); original(boxes[next]);
                }}>
                  {boxes.map((box, index) => <option key={`${box.col}:${box.row}`} value={index}>第 {index + 1}/{boxes.length} 段 · {comparison?.confirmed.some(stamp => stamp.item === selected.id && stamp.col === box.col && stamp.row === box.row) ? '已确认' : '待校'}</option>)}
                </select>
                <button className="button secondary" onClick={() => original(piece)}>按原尺寸核对</button>
                <dl className="pair-readiness"><div><dt>旧稿</dt><dd>{leftStatus}</dd></div><div><dt>新稿</dt><dd>{rightStatus}</dd></div></dl>
                <p className="segment-readiness" role="status">{mode === 'wipe' ? '叠看遮挡一侧，请切回并排后核对' : canConfirm ? '两侧原图已完整呈现' : '两稿均完整呈现原图后可确认'}</p>
                {editable && (entryDone ? <button className="button secondary" disabled={busy} onClick={() => void confirm('undo')}>撤销对照确认</button>
                  : <button className="button primary" disabled={busy || !canConfirm} onClick={() => void confirm('confirm')}>确认此分段</button>)}
                {message && <p className="segment-readiness" role="status">{message}</p>}
              </div>
            </>}
          </div>
        </aside>
      </div>
    </section>
    {!probe && <HandoffPanel revision={revision} refresh={handoffRefresh} onOpenCell={openCell}
      onIssuesChange={() => { invalidate(); load(); }} />}
  </>;
}
