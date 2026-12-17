export type Box = { x0: number; y0: number; x1: number; y1: number };
export type Segment = Box & { col: number; row: number; confirmed: boolean; event_id: number };
export type Revision = { id: string; filename: string; number: number; width: number; height: number; max_level: number; tile_size: number };
export type Location = { revision_id: string; region_id: string | null; x: number; y: number; zoom: number };
export type Job = {
  id: string; filename: string; total_bytes: number; received_bytes: number; progress: number;
  state: 'awaiting' | 'uploading' | 'queued' | 'processing' | 'cancelling' | 'cancelled' | 'failed' | 'ready';
  stage: string; error: string | null; has_source?: boolean; base_revision_id: string | null; revision_id: string | null;
};
export type Album = { id: string; name: string; revision: Revision | null; revisions: Revision[]; job: Job | null; location: Location | null; pending_regions: number };
export type Area = Box & {
  id: string; label: string; state: 'pending' | 'confirmed'; segments: Segment[];
  annotation: { body: string; updated_at: string } | null;
};

export function previewUrl(id: string) {
  return `/api/revisions/${id}/preview.png`;
}

export function activeJob(state: Job['state']) {
  return ['awaiting', 'uploading', 'queued', 'processing', 'cancelling'].includes(state);
}

export async function request<T>(path: string, method = 'GET', data?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method, signal, cache: 'no-store',
    ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(typeof error?.detail === 'string' ? error.detail : `请求失败（${response.status}）`);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export function upload(job: Job, file: File, onProgress: (progress: number) => void, signal: AbortSignal) {
  return new Promise<Job>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Upload aborted', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/api/imports/${job.id}/content`);
    xhr.upload.onprogress = event => onProgress(event.loaded / file.size);
    const abort = () => xhr.abort();
    signal.addEventListener('abort', abort, { once: true });
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    xhr.onabort = () => reject(new DOMException('Upload aborted', 'AbortError'));
    xhr.onerror = () => reject(new Error('上传连接中断，请重试'));
    xhr.onload = () => {
      let response;
      try { response = JSON.parse(xhr.responseText); } catch { response = null; }
      if (xhr.status === 202) resolve(response as Job);
      else reject(new Error(typeof response?.detail === 'string' ? response.detail : '接收图稿失败，请重试'));
    };
    xhr.send(file);
  });
}
