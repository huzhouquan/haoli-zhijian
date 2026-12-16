import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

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

function App() {
  const connection = useConnection();

  return (
    <>
      <header className="site-header">
        <span className="registration-mark" aria-hidden="true" />
        <span>毫厘之间</span>
      </header>
      <main>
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
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
