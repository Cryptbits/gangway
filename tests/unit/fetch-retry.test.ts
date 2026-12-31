import { describe, expect, it, vi } from "vitest";
import { allowlistedFetch, AnchorFetchError } from "../../src/server/security/allowlisted-fetch";
import { ATTEMPT_TIMEOUT_MS, tuneNetwork } from "../../src/server/network/tuning";
import net from "node:net";

const ORIGIN = "https://anchor.example";
const reset = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) });
const tlsFail = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("unable to verify"), { code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" }) });
const env = (o: Record<string, string> = {}) => o as unknown as NodeJS.ProcessEnv;
const ok = () => new Response("hello", { status: 200 });

describe("allowlistedFetch: one retry for transient GET failures", () => {
  it("retries a connection reset once and then succeeds", async () => {
    const f = vi.fn<typeof fetch>().mockRejectedValueOnce(reset()).mockResolvedValueOnce(ok());
    const r = await allowlistedFetch(`${ORIGIN}/x`, { allowedOrigins: [ORIGIN], fetchImpl: f, retryDelayMs: 0 });
    expect(r.text).toBe("hello"); expect(f).toHaveBeenCalledTimes(2);
  });
  it("gives each attempt its own abort signal", async () => {
    const signals: AbortSignal[] = [];
    const f = vi.fn<typeof fetch>(async (_u, init) => { signals.push(init!.signal!); if (signals.length === 1) throw reset(); return ok(); });
    await allowlistedFetch(`${ORIGIN}/x`, { allowedOrigins: [ORIGIN], fetchImpl: f, retryDelayMs: 0 });
    expect(signals[0]).not.toBe(signals[1]);
  });
  it("gives up after the single retry and keeps the real cause", async () => {
    const f = vi.fn<typeof fetch>().mockRejectedValue(reset());
    const err = await allowlistedFetch(`${ORIGIN}/x`, { allowedOrigins: [ORIGIN], fetchImpl: f, retryDelayMs: 0 }).catch((e) => e);
    expect(err).toBeInstanceOf(AnchorFetchError); expect(err.kind).toBe("connection"); expect(err.info.causeCode).toBe("ECONNRESET"); expect(f).toHaveBeenCalledTimes(2);
  });
  it("never retries TLS failures (certificate checks are not something to retry around)", async () => {
    const f = vi.fn<typeof fetch>().mockRejectedValue(tlsFail());
    const err = await allowlistedFetch(`${ORIGIN}/x`, { allowedOrigins: [ORIGIN], fetchImpl: f, retryDelayMs: 0 }).catch((e) => e);
    expect(err.kind).toBe("tls"); expect(f).toHaveBeenCalledTimes(1);
  });
  it("never retries a POST (a replay could double-submit)", async () => {
    const f = vi.fn<typeof fetch>().mockRejectedValue(reset());
    const err = await allowlistedFetch(`${ORIGIN}/x`, { allowedOrigins: [ORIGIN], fetchImpl: f, retryDelayMs: 0, init: { method: "POST", body: "{}" } }).catch((e) => e);
    expect(err).toBeInstanceOf(AnchorFetchError); expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("tuneNetwork", () => {
  it("raises Node's 250 ms per-address attempt timeout and is idempotent", () => {
    const first = tuneNetwork(env());
    expect(net.getDefaultAutoSelectFamilyAttemptTimeout()).toBe(ATTEMPT_TIMEOUT_MS);
    expect(first.applied || net.getDefaultAutoSelectFamilyAttemptTimeout() === ATTEMPT_TIMEOUT_MS).toBe(true);
    expect(tuneNetwork(env()).applied).toBe(false);
  });
  it("can be switched off", () => { expect(tuneNetwork(env({ GANGWAY_NO_NET_TUNING: "1" })).applied).toBe(false); });
});
