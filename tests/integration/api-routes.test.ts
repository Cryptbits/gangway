// INTEGRATION (real route handlers, no network): origin/size/rate/validation behaviour of the HTTP layer.
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { resetEnvCacheForTests } from "../../src/server/config/environment";
import { envSource } from "../fixtures/world";
import { GET as health } from "../../src/app/api/health/route";
import { POST as createRoute } from "../../src/app/api/withdrawals/route";
import { GET as getOp } from "../../src/app/api/withdrawals/[operationId]/route";
import { POST as challenge } from "../../src/app/api/auth/[anchorId]/challenge/route";

beforeAll(() => { Object.assign(process.env, envSource({ RATE_LIMIT_PER_MINUTE: "1000", MAX_BODY_BYTES: "2048" })); });
beforeEach(() => resetEnvCacheForTests());
const req = (url: string, init: RequestInit = {}) => new Request("http://localhost:3000" + url, init);
const p = (o: Record<string, string>) => ({ params: Promise.resolve(o) });

describe("HTTP layer", () => {
  it("health reports testnet and no secrets", async () => {
    const r = await health(req("/api/health")); const j = await r.json();
    expect(r.status).toBe(200); expect(j.network).toBe("testnet"); expect(JSON.stringify(j)).not.toContain("aaaaaaaa");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
  it("rejects foreign origins", async () => {
    const r = await health(req("/api/health", { headers: { origin: "https://evil.example" } }));
    expect(r.status).toBe(403); expect((await r.json()).error.code).toBe("FORBIDDEN_ORIGIN");
  });
  it("answers the allowed origin with CORS headers only for it", async () => {
    const r = await health(req("/api/health", { headers: { origin: "http://localhost:3000" } }));
    expect(r.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
  });
  it("requires a bearer token and validates the body (stable error codes)", async () => {
    const noAuth = await createRoute(req("/api/withdrawals", { method: "POST", body: "{}" }));
    expect((await noAuth.json()).error.code).toBe("UNAUTHENTICATED");
    const bad = await createRoute(req("/api/withdrawals", { method: "POST", headers: { authorization: "Bearer " + "a".repeat(30) }, body: JSON.stringify({ nope: 1 }) }));
    expect(bad.status).toBe(400); expect((await bad.json()).error.code).toBe("BAD_REQUEST");
  });
  it("rejects oversize bodies", async () => {
    const r = await challenge(req("/api/auth/fx-anchor/challenge", { method: "POST", body: "x".repeat(5000) }), p({ anchorId: "fx-anchor" }));
    expect(r.status).toBe(413);
  });
  it("rejects unknown anchors without leaking internals", async () => {
    const r = await challenge(req("/api/auth/other/challenge", { method: "POST", body: JSON.stringify({ method: "sep45", account: "C" + "A".repeat(55) }) }), p({ anchorId: "other" }));
    expect((await r.json()).error.code).toBe("UNKNOWN_ANCHOR");
  });
  it("requires the operation token header", async () => {
    const r = await getOp(req("/api/withdrawals/abc", { headers: { authorization: "Bearer " + "a".repeat(30) } }), p({ operationId: "abc" }));
    expect((await r.json()).error.code).toBe("INVALID_OPERATION_TOKEN");
  });
});
