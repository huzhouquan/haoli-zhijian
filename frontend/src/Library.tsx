import { useEffect, useRef, useState } from 'react';
import type { DragEvent, FormEvent, ReactNode } from 'react';
import { Icon } from './icons';
import { activeJob, previewUrl, request, upload } from './libraryApi';
import type { Album, Job } from './libraryApi';

export function Library({ children }: { children: ReactNode }) {
  const [albums, setAlbums] = useState<Album[]>([]);
  const [name, setName] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    request<Album[]>('/albums', 'GET', undefined, abort.signal).then(setAlbums).catch(() => {
      if (!abort.signal.aborted) setError('无法载入本地图册，请检查后端连接。');
    }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [reload]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setPosting(true);
    setError('');
    try {
      const album = await request<Album>('/albums', 'POST', { name });
      window.location.hash = `#/album/${album.id}`;
    } catch (failure) { setError((failure as Error).message); }
    finally { setPosting(false); }
  }

  return (
    <>
      <section className="library collection" aria-labelledby="library-title">
        <div className="library-heading"><h1 id="library-title">我的图册</h1><button className="button primary" onClick={() => setShowCreate(!showCreate)} aria-expanded={showCreate}><Icon name="plus" />新建图册</button></div>
        {showCreate && <form className="name-form" onSubmit={create}><label htmlFor="new-album">图册名称</label><input id="new-album" maxLength={160} value={name} onChange={event => setName(event.target.value)} required autoFocus /><button className="button primary" disabled={posting || !name.trim()}>创建图册</button></form>}
        {error && <div className="library-error" role="alert">{error} <button className="button secondary" onClick={() => { setLoading(true); setError(''); setReload(count => count + 1); }}>刷新图册</button></div>}
        {loading ? <p role="status">正在读取图册…</p> : !albums.length && !error ? <p className="library-empty">新建图册后可导入第一稿 PNG，也可以先浏览下方样例。</p> : null}
        {albums.length > 0 && <ul className="album-grid">
          {albums.map(album => <li key={album.id}><a className="album-button" href={`#/album/${album.id}`}>
            {album.revision ? <img src={previewUrl(album.revision.id)} alt="" /> : <span className="empty-thumb"><Icon name="layers" size={24} /></span>}
            <span className="album-copy"><strong>{album.name}</strong><small>{album.revision ? (album.revisions.length > 1 ? `${album.revisions.length} 稿 · 打开对照` : `第一稿 · ${album.pending_regions} 个待校区域`) : activeJob(album.job?.state ?? 'cancelled') ? '导入进行中' : '等待导入第一稿'}</small></span><Icon name="right" />
          </a></li>)}
        </ul>}
      </section>
      {children}
    </>
  );
}

export function ImportPanel({ album, onImported, baseId = null }: { album: Album; onImported: () => void; baseId?: string | null }) {
  const [job, setJob] = useState(album.job?.base_revision_id === baseId ? album.job : null);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [posting, setPosting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const uploadController = useRef<AbortController | null>(null);
  const lock = useRef(false);
  const jobId = job?.id;
  const state = job?.state;

  useEffect(() => {
    if (!jobId || !state || (!activeJob(state) && (state !== 'failed' || job?.has_source !== undefined))) return;
    const abort = new AbortController();
    let next: number | undefined;
    async function poll() {
      try {
        const current = await request<Job>(`/imports/${jobId}`, 'GET', undefined, abort.signal);
        if (abort.signal.aborted) return;
        setJob(current);
        if (current.state === 'ready') { onImported(); return; }
        if (!activeJob(current.state)) return;
      } catch {
        if (!abort.signal.aborted) setError('无法追踪导入进度，正在重新连接。');
      }
      if (!abort.signal.aborted) next = window.setTimeout(poll, 400);
    }
    next = window.setTimeout(poll, 250);
    return () => { abort.abort(); window.clearTimeout(next); };
  }, [jobId, state, job?.has_source, onImported]);

  async function start(file: File) {
    if (lock.current || (job && activeJob(job.state))) return;
    if (!file.size) { setError('文件为空，请选择一张 PNG。'); return; }
    if (file.size > 1024 ** 3) { setError('PNG 文件最大支持 1 GiB。'); return; }
    lock.current = true;
    setPosting(true);
    setError('');
    let created: Job | undefined;
    try {
      created = await request<Job>(`/albums/${album.id}/imports`, 'POST', { filename: file.name, size: file.size, base_revision_id: baseId });
      setJob(created);
      const controller = new AbortController();
      uploadController.current = controller;
      setUploadProgress(0);
      setPosting(false);
      const current = await upload(created, file, setUploadProgress, controller.signal);
      setJob(current);
    } catch (failure) {
      if ((failure as Error).name !== 'AbortError') {
        setError((failure as Error).message);
        if (created) {
          const current = await request<Job>(`/imports/${created.id}`).catch(() => null);
          if (current) setJob(current);
        }
      }
    } finally {
      uploadController.current = null;
      setUploadProgress(null);
      setPosting(false);
      lock.current = false;
    }
  }

  async function update(action: 'cancel' | 'retry') {
    if (!job) return;
    setError('');
    try {
      const updated = await request<Job>(`/imports/${job.id}/${action}`, 'POST');
      setJob(updated);
      if (action === 'cancel') uploadController.current?.abort();
    } catch (failure) { setError((failure as Error).message); }
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length > 1) { setError('一次请选择一个文件。'); return; }
    const file = event.dataTransfer.files[0];
    if (file) void start(file);
  }

  const active = !!job && activeJob(job.state);
  const ratio = uploadProgress ?? job?.progress ?? 0;
  return (
    <section className="import-section" aria-labelledby="import-heading">
      <h2 id="import-heading">{baseId ? '导入新版' : '导入第一稿'}</h2>
      <div className={`drop-zone ${dragging ? 'dragging' : ''}`} onDragOver={event => { event.preventDefault(); setDragging(!active); }} onDragLeave={() => setDragging(false)} onDrop={drop}>
        <Icon name="layers" size={26} /><strong>拖放 PNG 图稿</strong><span>无损 RGB8 · 最大 16,384 × 16,384 px</span>
        <input ref={input} type="file" accept="image/png,.png" aria-label="选择 PNG 图稿" className="file-input" onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void start(file);
        }} />
        <button className="button primary" disabled={active || posting} onClick={() => input.current?.click()}>选择 PNG</button>
      </div>
      {job && (
        <div className="import-job">
          <strong className="filename">{job.filename}</strong>
          {active && <>
            <div className="import-meter"><span role="status">{uploadProgress !== null ? '接收原稿' : job.stage || (job.state === 'awaiting' ? '等待上传' : '准备图稿')}</span><span>{Math.round(ratio * 100)}%</span></div>
            <progress aria-label="导入进度" max={1} value={ratio} />
            <button className="button secondary" disabled={job.state === 'cancelling'} onClick={() => void update('cancel')}>取消导入</button>
          </>}
          {job.state === 'failed' && <><p role="alert">{job.error || '导入失败'}</p><div className="flow-actions">{job.has_source && <button className="button secondary" onClick={() => void update('retry')}>重试处理</button>}<button className="button secondary" onClick={() => void update('cancel')}>清除失败作业</button></div></>}
          {job.state === 'cancelled' && <p role="status">导入已取消，可以重新选择 PNG。</p>}
        </div>
      )}
      {error && <p className="library-error" role="alert">{error}</p>}
    </section>
  );
}
