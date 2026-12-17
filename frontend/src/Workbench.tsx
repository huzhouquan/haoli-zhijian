import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { CAMPUS_NAME, SIZE, center, clamp, formatPosition, reviewAreas, sampleUrl, versionLabel, versions } from './campus';
import type { Bounds, Region, Version } from './campus';
import { Icon } from './icons';
import { useDrafts } from './useDrafts';
import type { MapControls } from './MapViewer';
import { regions } from './review';
import type { Review } from './review';

const MapViewer = lazy(() => import('./MapViewer').then(module => ({ default: module.MapViewer })));

export function Crop({ bounds, version, ratio = 2.2, padding = 1.22 }: { bounds: Bounds; version: Version; ratio?: number; padding?: number }) {
  const width = Math.min(SIZE, Math.max(bounds.width, bounds.height * ratio) * padding);
  const height = Math.min(SIZE, width / ratio);
  const x = clamp(bounds.x + (bounds.width - width) / 2, 0, SIZE - width);
  const y = clamp(bounds.y + (bounds.height - height) / 2, 0, SIZE - height);
  return (
    <span className="crop" style={{ aspectRatio: ratio }}>
      <img src={sampleUrl(version)} loading="lazy" alt="" draggable={false} style={{ width: `${SIZE / width * 100}%`, left: `${-x / width * 100}%`, top: `${-y / height * 100}%` }} />
    </span>
  );
}

function IconButton({ icon, label, pressed, disabled, onClick }: { icon: string; label: string; pressed?: boolean; disabled?: boolean; onClick: () => void }) {
  return <button className="icon-button" type="button" title={label} aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}><Icon name={icon} /></button>;
}

type WorkbenchProps = { version: Version; review: Review; setReview: Dispatch<SetStateAction<Review>>; persistent: boolean };

export function Workbench({ version, review, setReview, persistent }: WorkbenchProps) {
  const entries = regions(review, version);
  const controls = useRef<MapControls>(null);
  const [area, setArea] = useState<{ version: Version; id: string; navigate: boolean } | null>(null);
  const [zoom, setZoom] = useState(0);
  const [loadedVersion, setLoadedVersion] = useState<Version | null>(null);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [showMarker, setShowMarker] = useState(true);
  const [showMinimap, setShowMinimap] = useState(true);
  const [drawingVersion, setDrawingVersion] = useState<Version | null>(null);
  const drafts = useDrafts('sample');
  const [message, setMessage] = useState('');

  const selectedId = area?.version === version ? area.id : review.last?.version === version ? review.last.id : null;
  const selected = entries.find(entry => entry.id === selectedId) ?? entries[0];
  const activeIndex = entries.indexOf(selected);
  const navTarget = useMemo(() => area?.version === version && area.navigate ? { ...selected.bounds } : null, [area, selected.bounds, version]);
  const drawing = drawingVersion === version;
  const ready = loadedVersion === version;
  const key = `${version}:${selected.id}`;
  const savedNote = review.notes[key] ?? '';
  const draft = drafts.read(key) ?? savedNote;
  const hasNoteChange = draft !== savedNote;
  const preceding = version > 1 ? (version - 1) as Version : null;

  function select(region: Region) {
    setArea({ version, id: region.id, navigate: true });
    setDrawingVersion(null);
    setShowMarker(true);
    setMessage('');
    setReview(previous => ({ ...previous, last: { version, id: region.id } }));
  }

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
      if (event.key === 'Escape' && drawing) {
        event.preventDefault();
        setDrawingVersion(null);
        document.getElementById('frame-toggle')?.focus();
        return;
      }
      const delta = event.key === 'ArrowUp' || event.key === '[' ? -1 : event.key === 'ArrowDown' || event.key === ']' ? 1 : 0;
      if (!delta) return;
      const next = entries[activeIndex + delta];
      if (!next) return;
      event.preventDefault();
      select(next);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  });

  function capture(bounds: Bounds) {
    const index = (review.boxes[version]?.length ?? 0) + 1;
    const region: Region = {
      id: `box-${index}`, title: `框选区域 ${index}`, kind: '自选', location: '原图坐标', bounds,
      description: '拖动框出的区域。可以记录需要核对的内容。',
    };
    setArea({ version, id: region.id, navigate: false });
    setRightOpen(true);
    setShowMarker(true);
    setDrawingVersion(null);
    setMessage('');
    setReview(previous => ({ ...previous, last: { version, id: region.id }, boxes: {
      ...previous.boxes, [version]: [...(previous.boxes[version] ?? []), region],
    } }));
  }

  function saveNote() {
    if (!hasNoteChange) return;
    setReview(previous => ({ ...previous, notes: { ...previous.notes, [key]: draft }, last: { version, id: selected.id } }));
    setMessage(key);
    drafts.write(key, null);
  }

  const onReady = useCallback((available: boolean) => setLoadedVersion(available ? version : null), [version]);

  return (
    <main className={`desk ${leftOpen ? '' : 'without-index'} ${rightOpen ? '' : 'without-review'}`}>
      <div className="desk-bar" aria-label="图纸工具">
        <div className="desk-context">
          <IconButton icon="layers" label={leftOpen ? '收起定位栏' : '展开定位栏'} pressed={leftOpen} onClick={() => setLeftOpen(!leftOpen)} />
          <span className="bar-divide" />
          <span className="active-drawing">样例 · 单稿</span>
          <span className="draft-indicator">{versionLabel(version)}</span>
        </div>
        <div className="desk-actions">
          <div className="zoom-group" aria-label="缩放工具">
            <IconButton icon="minus" label="缩小" disabled={!ready} onClick={() => controls.current?.zoomBy(0.8)} />
            <button className="zoom-value" title="原尺寸 100%" aria-label="原尺寸 100%" onClick={() => controls.current?.actualSize()} disabled={!ready}>{ready ? `${zoom}%` : '—'}</button>
            <IconButton icon="plus" label="放大" disabled={!ready} onClick={() => controls.current?.zoomBy(1.25)} />
          </div>
          <button className="tool-button" disabled={!ready} onClick={() => controls.current?.fit()}><Icon name="fit" />适屏</button>
          <span className="bar-divide" />
          <button id="frame-toggle" className="tool-button" disabled={!ready} aria-pressed={drawing} onClick={() => setDrawingVersion(drawing ? null : version)}><Icon name="frame" />框选</button>
          <IconButton icon="marker" label="显示区域框" pressed={showMarker} onClick={() => setShowMarker(!showMarker)} />
          <IconButton icon="map" label="显示缩略地图" pressed={showMinimap} onClick={() => setShowMinimap(!showMinimap)} />
        </div>
        <div className="desk-end">
          <button className="tool-button" aria-label={rightOpen ? '收起批注栏' : '展开批注栏'} aria-pressed={rightOpen} onClick={() => setRightOpen(!rightOpen)}><Icon name="panel" />批注</button>
        </div>
      </div>

      <aside className="index panel" aria-label="稿次与定位" hidden={!leftOpen}>
        <div className="index-top">
          <h2>稿次</h2>
          <nav className="version-tabs" aria-label="样例稿次">
            {versions.map(item => <a href={`#/review/${item.id}`} key={item.id} aria-current={version === item.id ? 'page' : undefined}>{item.label}</a>)}
          </nav>
        </div>
        <div className="list-heading"><h2>{version === 1 ? '起始核对' : '核对位置'}</h2><span>{entries.length} 处</span></div>
        <ul className="region-list">
          {entries.map((entry, index) => (
            <li key={entry.id}>
              <button className="region-button" aria-current={selected.id === entry.id ? 'true' : undefined} onClick={() => select(entry)}>
                <span className="region-thumb"><Crop bounds={entry.bounds} version={version} ratio={1} /></span>
                <span className="region-text"><strong>{entry.title}</strong><small>{entry.location}</small></span>
                <span className="region-number" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="index-footer">
          <button className="button secondary" aria-keyshortcuts="ArrowUp [" disabled={activeIndex === 0} onClick={() => select(entries[activeIndex - 1])}><Icon name="left" />上一处</button>
          <button className="button secondary" aria-keyshortcuts="ArrowDown ]" disabled={activeIndex === entries.length - 1} onClick={() => select(entries[activeIndex + 1])}>下一处<Icon name="right" /></button>
        </div>
      </aside>

      <div className="drawing-area">
        <Suspense fallback={<div className="map-stage"><div className="map-feedback" role="status">正在加载图纸查看器…</div></div>}>
          <MapViewer key={version} version={version} controlsRef={controls} selection={selected.bounds} zoomTarget={navTarget} showMarker={showMarker} showMinimap={showMinimap} drawing={drawing} onReady={onReady} onZoomChange={setZoom} onBox={capture} />
        </Suspense>
        <footer className="drawing-footer"><span><strong>{SIZE} × {SIZE}</strong> px</span><span className="drawing-instructions">{drawing ? '拖动框选图纸区域 · Esc 退出框选' : '拖动平移 · 滚轮缩放'}</span></footer>
      </div>

      <aside className="inspector panel" aria-label="批注面板" hidden={!rightOpen}>
        <div className="inspector-head"><h2>核对记录</h2><span className="kind-tag">{selected.kind}</span></div>
        <div className="inspector-content">
          <section className="selected-info" aria-labelledby="selected-heading">
            <h3 id="selected-heading">{selected.title}</h3>
            <div className="location"><Icon name="pin" size={14} />{selected.location}</div>
            <p>{selected.description}</p>
            <p className="position"><span>区域中心</span><code>{formatPosition(center(selected.bounds))}</code><span>px</span></p>
          </section>
          {preceding && (
            <div className="comparison" aria-label="前后稿局部预览">
              <figure><Crop bounds={selected.bounds} version={preceding} ratio={1.55} padding={1.58} /><figcaption>{versionLabel(preceding)}</figcaption></figure>
              <figure><Crop bounds={selected.bounds} version={version} ratio={1.55} padding={1.58} /><figcaption>{versionLabel(version)}</figcaption></figure>
            </div>
          )}
          <section className="note-section">
            <label htmlFor="review-note"><Icon name="note" />批注</label>
            <textarea id="review-note" rows={4} maxLength={1000} placeholder="记录这一区域的核对意见…" value={draft} onChange={event => { drafts.write(key, event.target.value); setMessage(''); }} />
            {drafts.warning && <p role="alert">无法暂存草稿，请先保存批注再离开。</p>}
            <div className="note-footer"><span role="status">{message === key ? (persistent ? '批注已保存到此浏览器' : '批注仅保留在本次会话') : hasNoteChange ? '有未保存修改' : savedNote ? '已保存' : ''}</span><button className="button primary" disabled={!hasNoteChange} onClick={saveNote}>保存批注</button></div>
          </section>
        </div>
      </aside>
    </main>
  );
}

export function Collection({ review }: { review: Review }) {
  const version = review.last?.version ?? 1;
  const last = review.last ? regions(review, version).find(entry => entry.id === review.last?.id) : null;
  return (
    <main className="collection">
      <div className="collection-heading"><h1>样例图册</h1></div>
      <article className="sample-card">
        <a className="sample-art" href={`#/review/${version}`} aria-label={`打开${CAMPUS_NAME}`}>
          <img src={sampleUrl(1)} alt="展示校园建筑、水系、步行路线和图例的导览图" />
        </a>
        <div className="sample-body">
          <span className="sample-kicker"><Icon name="layers" />三稿样例</span>
          <h2>{CAMPUS_NAME}</h2>
          <p>逐稿核对房号、跨格路线、入口箭头与图例。</p>
          <div className="sample-metadata">
            <span>{versions.length} 个稿次</span><span>{reviewAreas[2].length + reviewAreas[3].length} 处复核位置</span><span>{SIZE} × {SIZE} px</span>
          </div>
          {last && <p className="recent-location">上次位置 <strong>{versionLabel(version)} · {last.title}</strong></p>}
          <a className="button primary sample-open" href={`#/review/${version}`}>{last ? '继续校对' : '体验三稿样例'}<Icon name="arrow" size={18} /></a>
          <nav className="sample-versions" aria-label="直接打开稿次">
            {versions.map(item => <a href={`#/review/${item.id}`} key={item.id}><strong>{item.label}</strong><span>{item.summary}</span><Icon name="right" size={14} /></a>)}
          </nav>
        </div>
      </article>
    </main>
  );
}
