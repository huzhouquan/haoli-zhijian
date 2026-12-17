import { useEffect, useRef, useState } from 'react';
import { CompareDesk } from './CompareDesk';
import type { ProbeResult, ProbeStop } from './CompareDesk';
import { request } from './libraryApi';
import type { Album, Box, Job } from './libraryApi';
import type { Strategy } from './tileLoader';
import tracks from './labTracks.json';
import './laboratory.css';

const STRATEGIES: Record<Strategy, string> = {
  A: '原生按需', B: '固定预算与预取', C: '配对优先与过期取消', D: '配对与压力反馈',
};
const TRACKS = Object.keys(tracks) as (keyof typeof tracks)[];
const LABEL = { ready: '双侧原图就绪', failed: '图块失败', timeout: '超时', superseded: '下一站取代', cancelled: '用户取消' };
const DEADLINE = 2000;
const MIB = 1024 ** 2;
type Memory = { version: number | null; current: number | null; limit: number | null; peak?: number | null; available: boolean; detail: string };
type Metric = {
  memory: Memory; queue: number; running: number; cache_bytes: number; cache_limit: number; pressure_stage: number;
  max_queue: number; max_workers: number; session: Record<string, number> | null;
};
type Row = Omit<ProbeResult, 'status'> & { target: Box; status: keyof typeof LABEL; round: number; elapsed_ms: number };
type Sample = { elapsed_ms: number; memory_bytes: number | null; cache_bytes: number; queue: number; running: number; pressure_stage: number };
type Run = {
  strategy: Strategy; track: keyof typeof tracks; rows: Row[]; samples: Sample[]; summary: Metric | null;
  revisions: string[]; browser_viewport: [number, number, number]; recorded_at: string;
  rounds: { elapsed_ms: number; counters: Metric['session'] }[];
};

function extendedRoute(track: keyof typeof tracks) {
  return Array.from({ length: 30 }, (_, index) => {
    if (track === 'cold') return [(index + 1) / 32, 0.51];
    if (track === 'jumps') return [((index * 17) % 31 + 0.5) / 32, ((index * 13) % 29 + 1.5) / 32];
    return tracks.revisit.points[index % 2];
  });
}

const wait = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));
const nextPaint = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
const format = (number: number | null | undefined) => number == null ? '不可用' : `${(number / MIB).toFixed(1)} MiB`;
const ms = (value: number | null) => value == null ? '—' : value.toFixed(1);

function target(point: number[], width: number, height: number) {
  const x = Math.floor(point[0] * width / 256) * 256;
  const y = Math.floor(point[1] * height / 256) * 256;
  return { x0: x, y0: y, x1: Math.min(width, x + 256), y1: Math.min(height, y + 256) };
}

async function demoAlbum(signal: AbortSignal) {
  const album = await request<Album>('/albums', 'POST', { name: '校园导览图 · 调度实验' }, signal);
  let base: string | null = null;
  for (const version of [1, 2]) {
    const filename = `campus-v${version}.png`;
    const sample = await fetch(`/samples/campus/${filename}`, { signal, cache: 'no-store' });
    if (!sample.ok) throw new Error('校园实验图稿不可用');
    const file = await sample.blob();
    let job: Job = await request<Job>(`/albums/${album.id}/imports`, 'POST', { filename, size: file.size, base_revision_id: base }, signal);
    const uploaded = await fetch(`/api/imports/${job.id}/content`, { method: 'PUT', body: file, signal });
    if (!uploaded.ok) throw new Error('实验图稿接收失败');
    for (let poll = 0; poll < 120; poll++) {
      job = await request<Job>(`/imports/${job.id}`, 'GET', undefined, signal);
      if (job.state === 'ready' || job.state === 'failed' || job.state === 'cancelled') break;
      await wait(250);
    }
    if (job.state !== 'ready' || !job.revision_id) throw new Error(job.error ?? '实验图稿导入超时');
    base = job.revision_id;
  }
  return request<Album>(`/albums/${album.id}`, 'GET', undefined, signal);
}

function MemoryChart({ samples }: { samples: Sample[] }) {
  const usable = samples.filter(sample => sample.memory_bytes !== null);
  if (usable.length < 2) return <p>资源组内存曲线不可用。完成回放后可查看应用图块缓存和排队记录。</p>;
  const max = Math.max(1, ...usable.map(sample => sample.memory_bytes ?? 0)) * 1.05;
  const elapsed = Math.max(1, usable[usable.length - 1].elapsed_ms);
  const line = usable.map(sample => `${40 + 514 * sample.elapsed_ms / elapsed},${110 - 96 * (sample.memory_bytes ?? 0) / max}`).join(' ');
  return <figure className="lab-chart">
    <figcaption>应用资源组内存 · 实测回放</figcaption>
    <svg viewBox="0 0 570 146" role="img" aria-label={`应用内存变化曲线，峰值 ${format(max / 1.05)}`}>
      <path d="M40 12V110H554" fill="none" stroke="currentColor" opacity=".4" />
      <polyline points={line} fill="none" stroke="#216957" strokeWidth="2.5" />
      <text x="42" y="138">0 s</text><text x="545" y="138" textAnchor="end">{(elapsed / 1000).toFixed(1)} s</text>
      <text x="46" y="20">{format(max / 1.05)}</text>
    </svg>
  </figure>;
}

export function Laboratory() {
  const [albums, setAlbums] = useState<Album[]>([]);
  const [picked, setPicked] = useState('');
  const [strategy, setStrategy] = useState<Strategy>('C');
  const [track, setTrack] = useState<keyof typeof tracks>('cold');
  const [prediction, setPrediction] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [stop, setStop] = useState<ProbeStop | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [run, setRun] = useState<Run | null>(null);
  const [live, setLive] = useState<Metric | null>(null);
  const [running, setRunning] = useState(false);
  const [extended, setExtended] = useState(false);
  const cancel = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const generation = useRef(0);
  const stopSequence = useRef(0);
  const session = useRef('');
  const measured = useRef<{ id: number; result?: ProbeResult } | null>(null);
  const demo = useRef<AbortController | null>(null);
  const current = albums.find(album => album.id === picked);
  const [old, revision] = current?.revisions.slice(-2) ?? [];
  const ready = old && revision && (strategy !== 'D' || live?.memory.available);

  useEffect(() => {
    const abort = new AbortController();
    request<Album[]>('/albums', 'GET', undefined, abort.signal).then(values => {
      const usable = values.filter(album => album.revisions.length >= 2);
      setAlbums(usable); setPicked(usable[0]?.id ?? '');
    }).catch(failure => { if (!abort.signal.aborted) setError((failure as Error).message); });
    function refresh() {
      void request<Metric>('/tile-metrics', 'GET', undefined, abort.signal).then(setLive).catch(() => {
        if (!abort.signal.aborted) setLive(null);
      });
    }
    refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => { abort.abort(); demo.current?.abort(); generation.current++; window.clearInterval(timer); };
  }, []);

  async function prepareDemo() {
    const controller = new AbortController();
    demo.current = controller;
    setLoading(true);
    setError('');
    try {
      const album = await demoAlbum(controller.signal);
      setAlbums(previous => [album, ...previous]); setPicked(album.id); reset(false);
    } catch (failure) { if (!controller.signal.aborted) setError((failure as Error).message); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }

  function reset(clearPrediction: boolean) {
    generation.current++;
    measured.current = null;
    setRunning(false); setRows([]); setRun(null); setStop(null); setAttempt(value => value + 1);
    if (clearPrediction) setPrediction('');
  }

  async function replay() {
    if (!old || !revision || !ready || running) return;
    setStop(null); setError(''); setRows([]); setRun(null); setRunning(true); setAttempt(value => value + 1);
    const ticket = ++generation.current;
    cancel.current = false;
    const rounds: Run['rounds'] = [];
    const started = performance.now();
    const results: Row[] = [];
    const samples: Sample[] = [];
    let summary: Metric | null = null;
    let sampling: Promise<void> | null = null;
    const sample = () => {
      sampling ??= request<Metric>(`/tile-metrics${session.current ? `?session=${session.current}` : ''}`)
        .then(value => {
          if (ticket !== generation.current) return;
          summary = value;
          samples.push({ elapsed_ms: performance.now() - started, memory_bytes: value.memory.current,
            cache_bytes: value.cache_bytes, queue: value.queue, running: value.running, pressure_stage: value.pressure_stage });
        }).catch(() => { summary = null; }).finally(() => { sampling = null; });
      return sampling;
    };
    const timer = window.setInterval(() => void sample(), 250);
    try {
      await nextPaint();
      await sample();
      const route = tracks[track];
      const points = extended ? extendedRoute(track) : route.points;
      const total = points.length * (extended ? 5 : 1);
      const dwell = extended ? (track === 'jumps' ? 55 : 125) : route.dwell_ms;
      const replayStart = performance.now();
      for (let index = 0; index < total; index++) {
        if (ticket !== generation.current) return;
        const id = ++stopSequence.current;
        const region = target(points[index % points.length], revision.width, revision.height);
        measured.current = { id };
        const startedStop = performance.now();
        setStop({ id, target: region, started: startedStop });
        const endRound = (index + 1) % points.length === 0;
        const fast = track === 'jumps' && !endRound;
        const deadline = fast ? dwell : DEADLINE;
        while (!measured.current?.result && ticket === generation.current && !cancel.current &&
               performance.now() - startedStop < deadline) {
          await wait(8);
        }
        if (ticket !== generation.current) return;
        const result = measured.current?.result;
        const timings = [result?.left_ms, result?.right_ms].map(value => value ?? 0);
        const late = Math.max(...timings) > deadline;
        const status = cancel.current ? 'cancelled' : !result || late ? (fast ? 'superseded' : 'timeout') : result.status;
        results.push({ id, left_ms: null, right_ms: null, pixel_signatures: [], ...result, status, target: region,
          round: Math.floor(index / points.length) + 1, elapsed_ms: performance.now() - startedStop });
        setRows([...results]);
        if (endRound || cancel.current) {
          await sampling;
          await sample();
          rounds.push({ elapsed_ms: performance.now() - replayStart, counters: (summary as Metric | null)?.session ?? null });
          if (cancel.current) { setStop(null); break; }
        } else await wait(Math.max(0, dwell - (performance.now() - startedStop)));
      }
      window.clearInterval(timer);
      await sampling;
      await sample();
      if (ticket !== generation.current) return;
      setRun({ strategy, track, rows: results, samples, summary, rounds, revisions: [old.id, revision.id],
        browser_viewport: [innerWidth, innerHeight, devicePixelRatio], recorded_at: new Date().toISOString() });
    } finally {
      window.clearInterval(timer);
      if (ticket === generation.current) setRunning(false);
    }
  }

  function save() {
    if (!run) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(run, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `haoli-${run.strategy}-${run.track}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const sessionStats = run?.summary?.session;
  const readyRows = rows.filter(row => row.status === 'ready');
  const times = readyRows.map(row => Math.max(row.left_ms ?? 0, row.right_ms ?? 0)).sort((a, b) => a - b);
  const median = times.length ? (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2 : null;

  return <main className="laboratory">
    <header className="lab-header">
      <div><h1>调度实验室</h1><p>固定同一组图稿和轨迹，观察两侧原图何时同时绘制完成。</p></div>
      <a href="#/" className="button secondary">返回图册</a>
    </header>
    {error && <p className="library-error" role="alert">{error}</p>}
    <section className="lab-card" aria-label="教学任务">
      <h2>先预测，再回放</h2>
      <p>预测反复回访时的命中率。运行同一轨迹后，对照缓存占用、读取字节和被下一站取代的停靠。</p>
      <label>我的预测<textarea value={prediction} onChange={event => setPrediction(event.target.value)} rows={2} maxLength={1200} /></label>
      <div className="lab-controls">
        <label>实验图册<select value={picked} disabled={running || loading} onChange={event => { setPicked(event.target.value); reset(false); }}>
          <option value="" disabled>选择至少有两稿的图册</option>
          {albums.map(album => <option value={album.id} key={album.id}>{album.name}</option>)}
        </select></label>
        <label>轨迹<select value={track} disabled={running} onChange={event => { setTrack(event.target.value as typeof track); reset(false); }}>
          {TRACKS.map(key => <option key={key} value={key}>{tracks[key].label}</option>)}
        </select></label>
        <label>策略<select value={strategy} disabled={running} onChange={event => { setStrategy(event.target.value as Strategy); reset(false); }}>
          {(Object.keys(STRATEGIES) as Strategy[]).map(code => <option key={code} value={code}>{code} · {STRATEGIES[code]}</option>)}
        </select></label>
        <button className="button secondary" onClick={() => void prepareDemo()} disabled={running || loading}>{loading ? '正在导入…' : '导入校园实验图'}</button>
        <label>回放规模<select disabled={running} value={extended ? 'extended' : 'short'} onChange={event => {
          setExtended(event.target.value === 'extended'); reset(false);
        }}><option value="short">教学 · 8 站</option><option value="extended">实测 · 5 轮 × 30 站</option></select></label>
        <button className="button primary" disabled={!ready || running || loading} onClick={() => void replay()}>{running ? '回放中…' : '运行轨迹'}</button>
        {running ? <button className="button secondary" onClick={() => { cancel.current = true; }}>取消回放</button>
          : <button className="button secondary" onClick={() => reset(true)}>重置实验</button>}
      </div>
    </section>
    <section className="lab-card" aria-label="实时状态">
      <h2>实时 · 服务端</h2>
      <p>{live ? `队列 ${live.queue}/${live.max_queue} · 并发 ${live.running}/${live.max_workers} · 缓存 ${format(live.cache_bytes)} / ${format(live.cache_limit)}` : '服务端指标不可用'}</p>
      <p>{live ? `应用资源组 ${format(live.memory.current)} / ${format(live.memory.limit)} · ${live.memory.detail}` : '正在等待本地服务。'}</p>
      {strategy === 'D' && !live?.memory.available && <p role="status">D 组无数据。当前环境继续使用固定预算策略。</p>}
    </section>
    {old && revision && <div inert={running} className={`lab-drawings ${running ? 'lab-playing' : ''}`}>
      <CompareDesk key={`${attempt}:${strategy}:${revision.id}`} old={old} revision={revision} editable={false} strategy={strategy}
        probe={{ stop, session: id => { session.current = id; },
          result: value => { if (measured.current?.id === value.id) measured.current.result = value; } }} />
    </div>}
    <section className="lab-card" aria-label="真实回放结果">
      <div className="lab-header"><h2>真实回放结果</h2>
        <button className="button secondary" disabled={!run} onClick={save}>下载本轮 JSON</button></div>
      {!rows.length ? <p>{running ? '正在等待第一处双侧原图。' : '本轮暂无数据。'}</p> : <>
        <p>{readyRows.length}/{rows.length} 站就绪 · 双侧等待中位数 {median === null ? '无数据' : `${ms(median)} ms`} · 浏览器 HTTP 缓存关闭</p>
        <p>{strategy === 'A' ? 'A 使用原生按需读取，应用图块缓存由调度组使用。' : sessionStats ?
          `应用缓存命中 ${sessionStats.hits ?? 0}/${sessionStats.requests ?? 0} · 磁盘接口读取 ${format(sessionStats.read_bytes ?? 0)} · 过期取消 ${sessionStats.cancelled ?? 0} · 无效读取 ${format(sessionStats.obsolete_bytes ?? 0)}` :
          '本轮缓存统计暂不可用。'}</p>
        <div className="lab-table"><table><thead><tr><th>停靠</th><th>原图位置</th><th>旧稿 ms</th><th>新稿 ms</th><th>结果</th></tr></thead>
          <tbody>{rows.map((row, index) => <tr key={row.id}><td>{index + 1}</td><td>({row.target.x0}, {row.target.y0})</td>
            <td>{ms(row.left_ms)}</td><td>{ms(row.right_ms)}</td><td>{LABEL[row.status]}</td></tr>)}</tbody></table></div>
        {run && <MemoryChart samples={run.samples} />}
      </>}
    </section>
  </main>;
}
