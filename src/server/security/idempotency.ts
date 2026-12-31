import { createHash } from "node:crypto";
import { GangwayError } from "../../domain/errors/errors";

interface Entry { fingerprint: string; expires: number; result: Promise<unknown> }

/**
 * In-memory idempotency (per server instance). Same key + same request returns the original result without
 * re-running side effects; same key + different request is rejected. Failures are not cached.
 * Clients must additionally persist and resubmit the *same signed payment* rather than building a new one.
 */
export class IdempotencyStore {
  private map = new Map<string, Entry>();
  constructor(private readonly ttlMs = 10 * 60_000, private readonly now: () => number = Date.now) {}

  async run<T>(scope: string, key: string, requestFingerprint: unknown, fn: () => Promise<T>): Promise<T> {
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(key)) throw new GangwayError("BAD_REQUEST", "Idempotency-Key must be 8-128 URL-safe characters");
    const t = this.now();
    for (const [k, e] of this.map) if (e.expires <= t) this.map.delete(k);
    const id = `${scope}:${key}`;
    const fp = createHash("sha256").update(JSON.stringify(requestFingerprint)).digest("hex");
    const hit = this.map.get(id);
    if (hit) {
      if (hit.fingerprint !== fp) throw new GangwayError("BAD_REQUEST", "Idempotency-Key was already used with a different request");
      return hit.result as Promise<T>;
    }
    const result = fn();
    this.map.set(id, { fingerprint: fp, expires: t + this.ttlMs, result });
    try { return await result; } catch (e) { this.map.delete(id); throw e; }
  }
}
