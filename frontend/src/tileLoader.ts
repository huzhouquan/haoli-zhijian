export type Strategy = 'A' | 'B' | 'C' | 'D';
export type Coordinate = [number, number, number];
type Side = 'left' | 'right';
type PanePlan = { revision: string; visible: Coordinate[]; nearby: Coordinate[] };

type Epoch = {
  number: number; plans: Partial<Record<Side, PanePlan>>; ready: Promise<void>;
  resolve: () => void; reject: (failure: unknown) => void; sent: boolean;
};

export class PairTileLoader {
  readonly id = crypto.randomUUID();
  private epoch?: Epoch;

  constructor(readonly strategy: Strategy, readonly isolated = false) {}

  prepare(side: Side, epoch: number, plan: PanePlan): Promise<void> {
    if (this.strategy === 'A') return Promise.resolve();
    if (this.epoch && epoch < this.epoch.number) return Promise.reject(new DOMException('Expired view', 'AbortError'));
    if (this.epoch?.number !== epoch) {
      this.epoch?.reject(new DOMException('Expired view', 'AbortError'));
      let resolve!: () => void;
      let reject!: (failure: unknown) => void;
      const ready = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
      this.epoch = { number: epoch, plans: {}, ready, resolve, reject, sent: false };
    }
    const current = this.epoch;
    current.plans[side] = plan;
    if (!current.sent && current.plans.left && current.plans.right) {
      current.sent = true;
      void fetch(`/api/tile-work/${this.id}`, {
        method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ epoch, strategy: this.strategy, isolated: this.isolated, ...current.plans }),
      }).then(response => {
        if (!response.ok) throw new Error(`Tile plan HTTP ${response.status}`);
        current.resolve();
      }).catch(current.reject);
    }
    return current.ready;
  }

  tile(epoch: number, revision: string, [level, col, row]: Coordinate, signal: AbortSignal): Promise<ImageBitmap> {
    const root = this.strategy === 'A' ? `/api/revisions/${revision}/tiles` :
      `/api/tile-work/${this.id}/${epoch}/${revision}`;
    // The managed queue cancels by epoch. Keep its response attached while the old frame is discarded.
    return loadBitmap(`${root}/${level}/${col}/${row}.png`, this.strategy === 'A' ? signal : undefined);
  }

  close() {
    this.epoch?.reject(new DOMException('Closed tile session', 'AbortError'));
    if (this.strategy !== 'A') void fetch(`/api/tile-work/${this.id}`, { method: 'DELETE', keepalive: true }).catch(() => {});
  }
}

export async function loadBitmap(url: string, signal?: AbortSignal): Promise<ImageBitmap> {
  const response = await fetch(url, { signal, cache: 'no-store' });
  if (!response.ok) throw new Error(`Tile HTTP ${response.status}`);
  return createImageBitmap(await response.blob());
}
