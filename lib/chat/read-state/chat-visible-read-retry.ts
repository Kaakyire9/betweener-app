type Timer = ReturnType<typeof setTimeout>;
type Attempt = () => Promise<'done' | 'retry'>;

/** One retry lane for a single focused thread; it is not durable storage. */
export class ChatVisibleReadRetryQueue {
  private readonly pending = new Map<string, Attempt>();
  private inFlightId: string | null = null;
  private cancelInFlight = false;
  private timer: Timer | null = null;
  private active = false;
  private disposed = false;
  private failures = 0;

  constructor(private readonly onSpaceAvailable?: () => void) {}

  enqueue(id: string, attempt: Attempt): boolean {
    if (this.disposed || (!this.pending.has(id) && this.pending.size >= 500)) return false;
    this.pending.set(id, attempt);
    if (!this.timer && !this.active) this.schedule();
    return true;
  }

  has(id: string) { return this.pending.has(id) || this.inFlightId === id; }

  /** Called once when the device actually reconnects; never overlaps an attempt. */
  wake() {
    if (this.disposed || this.active || !this.pending.size) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, 200);
  }

  remove(id: string) {
    if (this.pending.delete(id)) this.onSpaceAvailable?.();
    if (this.inFlightId === id) this.cancelInFlight = true;
  }

  dispose() {
    this.disposed = true;
    this.pending.clear();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule() {
    if (this.disposed || this.active || this.timer || !this.pending.size) return;
    // One shared retry lane starts promptly and backs off to five minutes.
    const delay = Math.min(300_000, 1000 * 2 ** Math.min(this.failures, 9));
    this.timer = setTimeout(() => { this.timer = null; void this.flush(); },
      Math.min(300_000, Math.round(delay * (1 + Math.random() * 0.2))));
  }

  private async flush() {
    if (this.disposed || this.active) return;
    const entry = this.pending.entries().next().value as [string, Attempt] | undefined;
    if (!entry) return;
    const [id, attempt] = entry;
    this.pending.delete(id);
    this.active = true;
    this.inFlightId = id;
    this.cancelInFlight = false;
    let result: 'done' | 'retry' = 'retry';
    try { result = await attempt(); } catch { /* transient failure */ }
    this.active = false;
    if (this.disposed) return;
    this.inFlightId = null;
    if (result === 'retry' && !this.cancelInFlight) {
      this.failures = Math.min(9, this.failures + 1);
      if (!this.pending.has(id)) this.pending.set(id, attempt);
    } else {
      this.failures = 0;
      this.onSpaceAvailable?.();
    }
    this.schedule();
  }
}
