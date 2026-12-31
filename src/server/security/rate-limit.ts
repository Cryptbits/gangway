/** Fixed-window in-memory limiter. Per-instance only (documented limitation for serverless hosting). */
export class RateLimiter {
  private windows = new Map<string, { start: number; count: number }>();
  constructor(private readonly limit: number, private readonly windowMs = 60_000, private readonly now: () => number = Date.now) {}

  /** Returns true if the request is allowed. */
  allow(key: string): boolean {
    const t = this.now();
    if (this.windows.size > 10_000) for (const [k, w] of this.windows) if (t - w.start >= this.windowMs) this.windows.delete(k);
    const w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) { this.windows.set(key, { start: t, count: 1 }); return true; }
    if (w.count >= this.limit) return false;
    w.count++;
    return true;
  }
}
