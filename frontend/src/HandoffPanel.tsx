import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { previewUrl, request } from './libraryApi';
import type { Revision } from './libraryApi';
import './handoff.css';
import { useDrafts } from './useDrafts';

const LABELS = { pending: '待校', confirmed: '已确认', carried: '沿用上版', recheck: '需重审', awaiting_reply: '待答复' };
const REASONS: Record<string, string> = { changed: '本格像素变化', neighbor: '变化格八邻域', association: '远端关联',
  full: '全量重审', no_comparison: '未建立对照', missing_digest: '摘要缺失', prior_unreviewed: '上一稿未建立有效确认',
  undo: '有撤销记录', issue: '仍有未结问题' };
const ACTIONS = { return: '退回修改', reply: '保存答复', close: '确认结案', reopen: '重新打开' };
type State = keyof typeof LABELS;
type Action = keyof typeof ACTIONS;
export type GridBox = [number, number, number, number];
type Reason = { code: string; origin?: [number, number]; source?: GridBox; target?: GridBox; detail?: string };
export type Cell = {
  id: string; col: number; row: number; bounds: GridBox; state: State; reasons: Reason[]; carry_chain: number[];
  origin: { number: number; events: { id: number; created_at: string }[] } | null;
  manual: { id: number }[];
};
type IssueEvent = { id: number; action: Action; body: string; revision_number: number; created_at: string };
type Issue = IssueEvent & { issue_id: string; col: number; row: number; state: 'waiting' | 'answered' | 'closed'; events: IssueEvent[] };
type Link = { link_id: string; source: GridBox; target: GridBox };
type Handoff = { cells: Cell[]; counts: Record<State, number>; active: boolean; links: Link[]; issues: Issue[]; state: string };
type Report = { id: string; html: string; json: string };
type Props = { revision: Revision; refresh: number; onOpenCell: (cell: Cell) => void; onIssuesChange: () => void };
const PAGE_SIZE = 40;

function coords(box: GridBox) {
  return `(${box[0]}, ${box[1]}) → (${box[2]}, ${box[3]}) px`;
}

function cellLabel(cell: Cell) {
  return `校对格 ${cell.col}, ${cell.row}`;
}

function outline(box: GridBox) {
  return { x: box[0], y: box[1], width: box[2] - box[0], height: box[3] - box[1] };
}

function isBox(box: GridBox) {
  return box[2] > box[0] && box[3] > box[1];
}

function reasonLabel(reason: Reason) {
  if (reason.source && reason.target) return `${REASONS[reason.code]} · ${coords(reason.source)} ↔ ${coords(reason.target)}`;
  if (reason.origin) return `${REASONS[reason.code]} · 变化格 ${reason.origin.join(', ')}`;
  return reason.detail ?? REASONS[reason.code];
}

export function HandoffPanel({ revision, refresh, onOpenCell, onIssuesChange }: Props) {
  const endpoint = `/revisions/${revision.id}/handoff`;
  const [view, setView] = useState<Handoff | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [filter, setFilter] = useState<State | 'all'>('all');
  const [page, setPage] = useState(0);
  const [message, setMessage] = useState('');
  const drafts = useDrafts(`issue:${revision.id}`);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<Report>();
  const [drawing, setDrawing] = useState(false);
  const [source, setSource] = useState<GridBox>();
  const [target, setTarget] = useState<GridBox>();
  const [draft, setDraft] = useState<GridBox>();
  const drag = useRef<{ pointer: number; x: number; y: number } | null>(null);
  const running = useRef(false);
  const currentCell = view?.cells.find(cell => cell.id === selected) ?? view?.cells[0];
  const body = currentCell ? drafts.read(currentCell.id) ?? '' : '';
  const visible = view?.cells.filter(cell => filter === 'all' || filter === cell.state) ?? [];
  const lastPage = Math.max(0, Math.ceil(visible.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const issues = view?.issues.filter(issue => issue.col === currentCell?.col && issue.row === currentCell.row) ?? [];
  const viewable = Boolean(view?.active && (revision.number === 1 || view.state !== 'unverified'));

  useEffect(() => {
    const controller = new AbortController();
    request<Handoff>(endpoint, 'GET', undefined, controller.signal).then(setView).catch(failure => {
      if (!controller.signal.aborted) setError((failure as Error).message);
    });
    return () => controller.abort();
  }, [endpoint, refresh]);

  async function perform<T>(operation: () => Promise<T>, success: (result: T) => void) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try { success(await operation()); }
    catch (failure) { setError((failure as Error).message); }
    finally { running.current = false; setBusy(false); }
  }

  function changeIssue(action: Action, issue?: Issue) {
    if (!currentCell) return;
    void perform(() => request<Handoff>(`${endpoint}/issues`, 'POST', { action, body: body.trim(),
      col: currentCell.col, row: currentCell.row, request_id: crypto.randomUUID(),
      issue_id: issue?.issue_id, expected_event: issue?.id }), result => {
      setView(result); drafts.write(currentCell.id, null); setMessage(`已记录 · ${ACTIONS[action]}`); onIssuesChange();
    });
  }

  function mapPoint(event: PointerEvent<SVGSVGElement>) {
    const space = event.currentTarget.getBoundingClientRect();
    const scale = Math.min(space.width / revision.width, space.height / revision.height);
    if (scale <= 0) return null;
    const x = (event.clientX - space.left - (space.width - revision.width * scale) / 2) / scale;
    const y = (event.clientY - space.top - (space.height - revision.height * scale) / 2) / scale;
    return { x: Math.max(0, Math.min(revision.width, Math.round(x))),
      y: Math.max(0, Math.min(revision.height, Math.round(y))) };
  }

  function selection(event: PointerEvent<SVGSVGElement>): GridBox | undefined {
    const start = drag.current;
    const end = mapPoint(event);
    if (!start || start.pointer !== event.pointerId || !end) return;
    return [Math.min(start.x, end.x), Math.min(start.y, end.y), Math.max(start.x, end.x), Math.max(start.y, end.y)];
  }

  function begin(event: PointerEvent<SVGSVGElement>) {
    if (!drawing || event.button !== 0 || target) return;
    const start = mapPoint(event);
    if (!start) return;
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    drag.current = { pointer: event.pointerId, ...start };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function end(event: PointerEvent<SVGSVGElement>) {
    const box = selection(event);
    drag.current = null;
    setDraft(undefined);
    if (!box || !isBox(box)) return;
    if (source) setTarget(box);
    else setSource(box);
  }

  function clearBoxes() {
    drag.current = null;
    setDrawing(false);
    setSource(undefined);
    setTarget(undefined);
    setDraft(undefined);
  }

  function saveLink() {
    if (!source || !target) return;
    void perform(() => request<Handoff>(`${endpoint}/links`, 'POST', { source, target }), result => {
      setView(result); clearBoxes(); setMessage('已保存关联');
    });
  }

  return <section id="handoff-workflow" className="handoff-panel panel" aria-label="校对交接">
    <div className="handoff-header">
      <div><h2>校对交接</h2><p>第 {revision.number} 稿{view && !view.active ? ' · 历史稿次' : ''}</p></div>
      <div className="handoff-export">
        {report && <><a className="button secondary" href={report.html}>下载 HTML</a><a className="button secondary" href={report.json}>下载 JSON</a></>}
        <button className="button primary" disabled={!view || busy} onClick={() => void perform(
          () => request<Report>(`/revisions/${revision.id}/reports`, 'POST'), setReport)}>生成报告快照</button>
      </div>
    </div>
    {error && <p className="library-error" role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!view ? <p role="status">正在读取校对交接…</p> : <>
      <div className="handoff-counts" aria-label="校对格统计">
        {(Object.entries(LABELS) as [State, string][]).map(([state, label]) => <button key={state}
          className={`handoff-key state-${state}`} aria-pressed={filter === state} onClick={() => { setFilter(filter === state ? 'all' : state); setPage(0); }}>
          <span>{label}</span> <strong data-state={state}>{view.counts[state]}</strong>
        </button>)}
      </div>
      <div className="handoff-columns">
        <div className="handoff-map">
          <div className="handoff-map-actions">
            <h3>校对地图</h3>
            {view.active && <button className="button secondary" aria-pressed={drawing} onClick={() => drawing ? clearBoxes() : setDrawing(true)}>
              {drawing ? '取消关联框选' : '框选关联'}
            </button>}
          </div>
          {drawing && <p role="status">{target ? '已选定两个框，可以保存关联。' : source ? '请拖动框选第二处区域。' : '请拖动框选第一处区域。'}</p>}
          <svg aria-label="校对格与关联范围" className={drawing ? 'handoff-drawing' : undefined} viewBox={`0 0 ${revision.width} ${revision.height}`}
            tabIndex={drawing ? 0 : undefined}
            onPointerDown={begin} onPointerMove={event => { if (drag.current) setDraft(selection(event)); }}
            onPointerUp={end} onPointerCancel={() => { drag.current = null; setDraft(undefined); }}
            onKeyDown={event => { if (event.key === 'Escape') clearBoxes(); }}>
            <image href={previewUrl(revision.id)} width={revision.width} height={revision.height} />
            {view.cells.map(cell => <rect key={cell.id} {...outline(cell.bounds)} data-cell={cell.id} data-state={cell.state}
              className={`handoff-cell state-${cell.state} ${currentCell?.id === cell.id ? 'selected' : ''}`}
              onClick={() => { if (!drawing) setSelected(cell.id); }}><title>{cellLabel(cell)} · {LABELS[cell.state]}</title></rect>)}
            {view.links.flatMap(link => [link.source, link.target].map((box, index) =>
              <rect key={`${link.link_id}-${index}`} {...outline(box)} className="handoff-link-box" />))}
            {[source, target, draft].map((box, index) => box && <rect key={index} {...outline(box)} className="handoff-link-box draft" />)}
          </svg>
          {source && <p className="coordinates">{coords(source)}{target && ` ↔ ${coords(target)}`}</p>}
          {target && <button className="button primary" onClick={saveLink} disabled={busy}>保存关联</button>}
          {!!view.links.length && <ul className="handoff-links">{view.links.map(link => <li key={link.link_id}>
            <span>{coords(link.source)} ↔ {coords(link.target)}</span>
            {view.active && <button className="button secondary" disabled={busy} onClick={() => void perform(() => request<Handoff>(
              `${endpoint}/links/${link.link_id}`, 'DELETE'), setView)}>解除关联</button>}
          </li>)}</ul>}
        </div>
        <div className="handoff-list">
          <label>筛选校对格<select value={filter} onChange={event => { setFilter(event.target.value as typeof filter); setPage(0); }}>
            <option value="all">全部状态</option>
            {(Object.entries(LABELS) as [State, string][]).map(([state, label]) => <option key={state} value={state}>{label}</option>)}
          </select></label>
          <ul className="handoff-cells" aria-label="校对格清单">
            {visible.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(cell => <li key={cell.id}>
              <button data-cell={cell.id} data-state={cell.state} aria-pressed={currentCell?.id === cell.id} onClick={() => setSelected(cell.id)}>
                {cellLabel(cell)} <span>{LABELS[cell.state]}</span>
              </button></li>)}
          </ul>
          {!visible.length && <p>此状态下没有校对格。</p>}
          {lastPage > 0 && <div className="handoff-page">
            <button className="button secondary" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>上一页</button>
            <span>{currentPage + 1} / {lastPage + 1}</span>
            <button className="button secondary" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>下一页</button>
          </div>}
          {currentCell && <div aria-label="当前校对格" className="handoff-focus">
            <h3>{cellLabel(currentCell)} · {LABELS[currentCell.state]}</h3><p className="coordinates">{coords(currentCell.bounds)}</p>
            {!!currentCell.reasons.length && <ul>{currentCell.reasons.map((reason, index) => <li key={index}>{reasonLabel(reason)}</li>)}</ul>}
            {currentCell.origin && <p>人工确认来源 · 第 {currentCell.origin.number} 稿 · 事件 {currentCell.origin.events.map(event => event.id).join(', ')}
              {currentCell.carry_chain.length > 1 && <> · {currentCell.carry_chain.map(number => `第 ${number} 稿`).join(' → ')}</>}</p>}
            <button className="button secondary" disabled={!viewable} onClick={() => onOpenCell(currentCell)}>进入原图复核</button>
            {!!issues.length && <ul className="handoff-issues">{issues.map(issue => <li key={issue.issue_id}>
              <strong>{{ waiting: '待答复', answered: '待重新确认或结案', closed: '已结案' }[issue.state]}</strong>
              <ol>{issue.events.map(event => <li key={event.id}><span>第 {event.revision_number} 稿 · {ACTIONS[event.action]}</span><p>{event.body}</p></li>)}</ol>
              {view.active && <div className="handoff-issue-actions">
                {issue.state === 'waiting' && <button className="button secondary" disabled={busy || !body.trim()} onClick={() => changeIssue('reply', issue)}>保存答复</button>}
                {issue.state === 'answered' && <button className="button secondary" disabled={busy || !currentCell.manual.length} onClick={() => changeIssue('close', issue)}>确认结案</button>}
                {issue.state !== 'waiting' && <button className="button secondary" disabled={busy || !body.trim()} onClick={() => changeIssue('reopen', issue)}>重新打开</button>}
              </div>}
            </li>)}</ul>}
            {view.active && <div className="handoff-note">
              <label>问题处理说明<textarea maxLength={4000} rows={3} value={body} readOnly={busy}
                onChange={event => drafts.write(currentCell.id, event.target.value || null)} /></label>
              {drafts.warning && <p role="alert">无法暂存草稿，请先提交说明再离开。</p>}
              <button className="button secondary" disabled={busy || !body.trim()} onClick={() => changeIssue('return')}>退回修改</button>
            </div>}
          </div>}
        </div>
      </div>
    </>}
  </section>;
}
