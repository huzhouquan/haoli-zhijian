import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CAMPUS_NAME, type Version } from './campus';
import { loadReview, saveReview } from './review';
import { Collection, Workbench } from './Workbench';
import { ImportedAlbum } from './ImportedReview';
import { Library } from './Library';
import { Laboratory } from './Laboratory';
import './style.css';
import './workspace.css';
import './library.css';

type Capability = { available: boolean; detail: string };
type Health = {
  status: 'ok';
  version: string;
  capabilities: { sqlite: Capability; vips_png: Capability };
};
type Connection = { state: 'checking' | 'offline' } | { state: 'online'; health: Health };

const POLL_INTERVAL_MS = 2_000;
const REQUEST_TIMEOUT_MS = 3_000;

function isCapability(value: unknown): value is Capability {
  return typeof value === 'object' && value !== null
    && 'available' in value && typeof value.available === 'boolean'
    && 'detail' in value && typeof value.detail === 'string';
}

function isHealth(value: unknown): value is Health {
  if (typeof value !== 'object' || value === null || !('capabilities' in value)) {
    return false;
  }
  const { capabilities } = value;
  return 'status' in value && value.status === 'ok'
    && 'version' in value && typeof value.version === 'string'
    && typeof capabilities === 'object' && capabilities !== null
    && 'sqlite' in capabilities && isCapability(capabilities.sqlite)
    && 'vips_png' in capabilities && isCapability(capabilities.vips_png);
}

function useConnection(): Connection {
  const [connection, setConnection] = useState<Connection>({ state: 'checking' });

  useEffect(() => {
    const lifetime = new AbortController();
    let nextPoll: number | undefined;

    async function poll() {
      const request = new AbortController();
      const abortRequest = () => request.abort();
      lifetime.signal.addEventListener('abort', abortRequest, { once: true });
      const timeout = window.setTimeout(abortRequest, REQUEST_TIMEOUT_MS);
      let result: Connection = { state: 'offline' };

      try {
        const response = await fetch('/api/health', { cache: 'no-store', signal: request.signal });
        if (response.ok) {
          const payload: unknown = await response.json();
          if (isHealth(payload)) result = { state: 'online', health: payload };
        }
      } catch {
        // The next poll handles temporary network errors and timeouts.
      } finally {
        window.clearTimeout(timeout);
        lifetime.signal.removeEventListener('abort', abortRequest);
      }

      if (!lifetime.signal.aborted) {
        setConnection(result);
        nextPoll = window.setTimeout(poll, POLL_INTERVAL_MS);
      }
    }

    void poll();
    return () => {
      window.clearTimeout(nextPoll);
      lifetime.abort();
    };
  }, []);

  return connection;
}

const statusText = {
  checking: '正在连接',
  online: '服务在线',
  offline: '服务离线',
};

function CapabilityRow({ label, capability }: { label: string; capability: Capability }) {
  return (
    <div className="detail-row">
      <dt>{label}</dt>
      <dd>
        <span className="capability-detail">{capability.detail}</span>
        <span className={capability.available ? 'available' : 'unavailable'}>
          {capability.available ? '可用' : '不可用'}
        </span>
      </dd>
    </div>
  );
}

function HealthStatus({ connection }: { connection: Connection }) {
  return (
      <main className="health-page">
        <section aria-labelledby="page-heading">
          <h1 id="page-heading">服务状态</h1>
          <div className="service-card">
            <div className="service-header">
              <h2>本地后端</h2>
              <span className={`status ${connection.state}`} role="status">
                {statusText[connection.state]}
              </span>
            </div>
            {connection.state === 'online' && (
              <dl className="details">
                <div className="detail-row">
                  <dt>应用版本</dt>
                  <dd>{connection.health.version}</dd>
                </div>
                <CapabilityRow label="SQLite" capability={connection.health.capabilities.sqlite} />
                <CapabilityRow label="PNG 图像" capability={connection.health.capabilities.vips_png} />
              </dl>
            )}
            {connection.state === 'offline' && (
              <p className="service-message">
                无法连接本地后端。请检查服务是否已启动，页面会自动重试。
              </p>
            )}
          </div>
        </section>
      </main>
  );
}

function App() {
  const [route, setRoute] = useState(window.location.hash);
  const [review, setReview] = useState(loadReview);
  const [persistent, setPersistent] = useState(true);
  const connection = useConnection();
  const reviewRoute = /^#\/review\/([123])$/.exec(route);
  const version = reviewRoute ? Number(reviewRoute[1]) as Version : null;
  const albumId = /^#\/album\/([0-9a-f]{32})$/.exec(route)?.[1];
  const servicePage = route === '#/service';
  const laboratory = route === '#/lab';

  useEffect(() => {
    const updateRoute = () => setRoute(window.location.hash);
    window.addEventListener('hashchange', updateRoute);
    return () => window.removeEventListener('hashchange', updateRoute);
  }, []);

  useEffect(() => { setPersistent(saveReview(review)); }, [review]);

  return (
    <div className={version || albumId ? 'app workbench-app' : 'app'}>
      <header className="site-header">
        <a className="brand" href="#/" aria-label="毫厘之间 · 返回图册"><span className="registration-mark" aria-hidden="true" /><span>毫厘之间</span></a>
        <nav className="breadcrumbs" aria-label="当前位置">
          <a href="#/" aria-current={!version && !albumId && !servicePage && !laboratory ? 'page' : undefined}>图册</a>
          {version && <><span aria-hidden="true">/</span><span aria-current="page">{CAMPUS_NAME}</span></>}
          {albumId && <><span aria-hidden="true">/</span><span aria-current="page">图纸工作区</span></>}
          {servicePage && <><span aria-hidden="true">/</span><span aria-current="page">服务状态</span></>}
          <a href="#/lab" aria-current={laboratory ? 'page' : undefined}>实验室</a>
        </nav>
        <a className={`service-link status ${connection.state}`} href="#/service" aria-label={`本地后端：${statusText[connection.state]}，查看服务状态`}>{statusText[connection.state]}</a>
      </header>
      {servicePage ? <HealthStatus connection={connection} /> : laboratory ? <Laboratory /> : version ? (
        <Workbench version={version} review={review} setReview={setReview} persistent={persistent} />
      ) : albumId ? <ImportedAlbum key={albumId} id={albumId} /> : <Library><Collection review={review} /></Library>}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
