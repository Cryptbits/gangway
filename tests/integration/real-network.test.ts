// REAL sockets on localhost (not fixtures): proves the failure classifier matches what Node/undici actually throws.
// No external network is used. The TLS case generates a throw-away self-signed cert with openssl and is skipped if openssl is absent.
import { describe, it, expect, afterAll } from "vitest";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowlistedFetch, AnchorFetchError } from "../../src/server/security/allowlisted-fetch";
import { toGangwayError } from "../../src/server/anchors/anchor-client";

const closers: (() => void)[] = [];
afterAll(() => closers.forEach((c) => c()));
const listen = (s: net.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => { closers.push(() => s.close()); r((s.address() as net.AddressInfo).port); }));

describe("allowlistedFetch against real local servers", () => {
  it("returns status/text and follows an in-allowlist redirect for GET", async () => {
    const port = await listen(http.createServer((req, res) => {
      if (req.url === "/a") { res.writeHead(302, { location: "/b" }); return res.end(); }
      res.end(req.url === "/b" ? "arrived" : "hi");
    }));
    const origin = `http://localhost:${port}`;
    expect(await allowlistedFetch(`${origin}/a`, { allowedOrigins: [origin] })).toMatchObject({ status: 200, text: "arrived", redirects: 1 });
  });

  it("refuses a real redirect to a non-allowlisted origin and reports its target", async () => {
    const port = await listen(http.createServer((_q, res) => { res.writeHead(302, { location: "https://evil.example/x" }); res.end(); }));
    const origin = `http://localhost:${port}`;
    const err = await allowlistedFetch(`${origin}/`, { allowedOrigins: [origin] }).catch((e) => e);
    expect(err).toBeInstanceOf(AnchorFetchError);
    expect(toGangwayError(err).details).toMatchObject({ failureKind: "redirect", redirectTo: "https://evil.example/x" });
  });

  it("classifies a real ECONNREFUSED", async () => {
    const s = net.createServer(); const port = await listen(s); await new Promise((r) => s.close(r)); // port now closed
    const origin = `http://localhost:${port}`;
    const g = toGangwayError(await allowlistedFetch(`${origin}/`, { allowedOrigins: [origin] }).catch((e) => e));
    expect(g.code).toBe("ANCHOR_UNREACHABLE"); expect(g.details).toMatchObject({ failureKind: "connection", causeCode: "ECONNREFUSED" });
  });

  it("classifies a real timeout (server accepts, never answers)", async () => {
    const port = await listen(http.createServer(() => { /* never respond */ }));
    const origin = `http://localhost:${port}`;
    const g = toGangwayError(await allowlistedFetch(`${origin}/`, { allowedOrigins: [origin], timeoutMs: 400 }).catch((e) => e));
    expect(g.details).toMatchObject({ failureKind: "timeout" });
  });

  const hasOpenssl = (() => { try { execFileSync("openssl", ["version"], { stdio: "ignore" }); return true; } catch { return false; } })();
  it.skipIf(!hasOpenssl)("classifies a real TLS trust failure with certificate verification ON, and says how to fix trust (not how to disable it)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-tls-"));
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { stdio: "ignore" });
    const port = await listen(https.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (_q, res) => res.end("secret")));
    const origin = `https://localhost:${port}`;
    const g = toGangwayError(await allowlistedFetch(`${origin}/`, { allowedOrigins: [origin] }).catch((e) => e));
    expect(g.details).toMatchObject({ failureKind: "tls" });
    expect(String(g.details?.causeCode)).toMatch(/SELF_SIGNED|ISSUER|VERIFY/);
    expect(String(g.details?.hint)).toMatch(/never disables certificate checks/);
  });
});
