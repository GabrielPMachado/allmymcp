import { startChild, type ChildHandle, type ChildSpec } from './child.js';

export type SpecResolver = (service: string, alias: string) => Promise<ChildSpec>;

interface Entry {
  promise: Promise<ChildHandle>;
  timer?: NodeJS.Timeout;
}

export class ChildPool {
  private readonly entries = new Map<string, Entry>();
  private readonly idleMs: number;

  constructor(private readonly resolve: SpecResolver, opts: { idleMs?: number } = {}) {
    this.idleMs = opts.idleMs ?? 600_000;
  }

  /**
   * Returns a live handle. Concurrent callers share one start (and its rejection).
   * If the entry is evicted (restart/closeAll/idle) or the handle died while awaiting,
   * starts fresh. A get racing closeAll therefore yields a new live handle, never a closed one.
   */
  async get(service: string, alias: string): Promise<ChildHandle> {
    const key = `${service}/${alias}`;
    for (;;) {
      let entry = this.entries.get(key);
      if (!entry) {
        const created: Entry = { promise: this.resolve(service, alias).then(startChild) };
        created.promise.catch(() => {
          if (this.entries.get(key) === created) this.entries.delete(key);
        });
        this.entries.set(key, created);
        entry = created;
      }
      const handle = await entry.promise; // a failed start rejects for every waiter
      if (this.entries.get(key) === entry && handle.alive) {
        this.touch(key, entry);
        return handle;
      }
      if (this.entries.get(key) === entry) this.evict(key, entry);
    }
  }

  async restart(service: string, alias: string): Promise<void> {
    const key = `${service}/${alias}`;
    const entry = this.entries.get(key);
    if (entry) await this.closeEntry(key, entry);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.entries].map(([key, entry]) => this.closeEntry(key, entry)));
  }

  private touch(key: string, entry: Entry): void {
    if (this.entries.get(key) !== entry) return;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => { void this.closeEntry(key, entry); }, this.idleMs);
    entry.timer.unref();
  }

  private evict(key: string, entry: Entry): void {
    clearTimeout(entry.timer);
    if (this.entries.get(key) === entry) this.entries.delete(key);
  }

  private async closeEntry(key: string, entry: Entry): Promise<void> {
    this.evict(key, entry);
    const handle = await entry.promise.catch(() => undefined);
    await handle?.close().catch(() => {});
  }
}
