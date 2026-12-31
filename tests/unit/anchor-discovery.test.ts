// REGRESSION: anchor discovery must tell network failure / HTTP failure / invalid response / unsupported / confirmed apart,
// preserve the real transport cause, and never promote an advertised URL to "supported".
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "../../src/shared/constants";
import { loadAnchors } from "../../src/server/config/anchors";
import { discoverCapabilities, requireWithdrawalCapabilities } from "../../src/server/anchors/capability-discovery";
import { clearCapabilityCache, getCapabilities } from "../../src/server/anchors/capability-cache";
import { classifyNetworkError } from "../../src/server/security/allowlisted-fetch";
import { GangwayError } from "../../src/domain/errors/errors";
import { envSource, issuer, serverKey } from "../fixtures/world";
import { WEB_AUTH_CONTRACT, makeChallenge } from "../fixtures/sep45";

const anchor = loadAnchors(envSource())[0]!;
const OTHER_CONTRACT = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F"; // valid C address, not the anchor's web-auth contract
const TOML = `
NETWORK_PASSPHRASE = "${TESTNET_PASSPHRASE}"
SIGNING_KEY = "${serverKey.publicKey()}"
TRANSFER_SERVER_SEP0024 = "https://anchor.example/sep24"
WEB_AUTH_FOR_CONTRACTS_ENDPOINT = "https://anchor.example/sep45/auth"
WEB_AUTH_CONTRACT_ID = "${WEB_AUTH_CONTRACT}"
[[CURRENCIES]]
code = "SRT"
issuer = "${issuer}"
`;
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const INFO = { withdraw: { SRT: { enabled: true, min_amount: 1, max_amount: 500 } } };

type Handler = (u: URL, init?: RequestInit) => Response | Promise<Response>;
function fake(over: Partial<Record<"toml" | "info" | "sep45", Handler>> = {}): typeof fetch {
  return (async (input: URL | string, init?: RequestInit) => {
    const u = new URL(String(input));
    if (u.pathname === "/.well-known/stellar.toml") return (over.toml ?? (() => new Response(TOML)))(u, init);
    if (u.pathname === "/sep24/info") return (over.info ?? (() => json(INFO)))(u, init);
    if (u.pathname === "/sep45/auth") return (over.sep45 ?? (async (x) => json({ authorization_entries: (await makeChallenge({ server: serverKey, client: x.searchParams.get("account")! })).b64 })))(u, init);
    return json({ error: "nope" }, 404);
  }) as typeof fetch;
}
// What Node/undici really throws for a certificate problem: TypeError("fetch failed") with the reason nested in `cause`.
const tlsFailure = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("unable to get local issuer certificate"), { code: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" }) });
const dnsFailure = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("getaddrinfo ENOTFOUND testanchor.stellar.org"), { code: "ENOTFOUND" }) });
const ipv6Failure = () => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new AggregateError([Object.assign(new Error("connect ENETUNREACH 2606::1"), { code: "ENETUNREACH" }), Object.assign(new Error("connect ETIMEDOUT 1.2.3.4"), { code: "ETIMEDOUT" })], ""), { code: "ETIMEDOUT" }) });

beforeEach(() => clearCapabilityCache());

describe("classifyNetworkError (reads undici's nested cause chain)", () => {
  it("TLS trust failure", () => expect(classifyNetworkError(tlsFailure())).toMatchObject({ kind: "tls", causeCode: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" }));
  it("DNS failure", () => expect(classifyNetworkError(dnsFailure())).toMatchObject({ kind: "dns", causeCode: "ENOTFOUND" }));
  it("timeout via AbortSignal.timeout", () => expect(classifyNetworkError(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })).kind).toBe("timeout"));
  it("connection errors inside an AggregateError (IPv6/IPv4 dual-stack)", () => expect(classifyNetworkError(ipv6Failure()).kind).toBe("timeout"));
  it("unknown stays unknown (never guesses)", () => expect(classifyNetworkError(new Error("boom")).kind).toBe("unknown"));
});

describe("discoverCapabilities: all good", () => {
  it("confirms SEP-24 and SEP-45 only after exercising both endpoints", async () => {
    const calls: string[] = [];
    const f = fake({ info: (u) => { calls.push(u.pathname); return json(INFO); }, sep45: async (u) => { calls.push(u.pathname); return json({ authorization_entries: (await makeChallenge({ server: serverKey, client: u.searchParams.get("account")! })).b64 }); } });
    const { capabilities: c } = await discoverCapabilities(anchor, f);
    expect(calls.sort()).toEqual(["/sep24/info", "/sep45/auth"]);
    expect(c.sep24).toMatchObject({ supported: "yes", evidence: { status: "confirmed" } });
    expect(c.auth.sep45).toMatchObject({ supported: "yes", evidence: { status: "confirmed" } });
    expect(c.assets[0]).toMatchObject({ inToml: "yes", withdrawEnabled: "yes" });
    expect(() => requireWithdrawalCapabilities(c, anchor.assets[0]!, "sep45")).not.toThrow();
  });
});

describe("discoverCapabilities: failure classes are distinguishable", () => {
  it("stellar.toml unreachable -> throws ANCHOR_UNREACHABLE carrying the real cause and a remediation hint", async () => {
    const err = await discoverCapabilities(anchor, fake({ toml: () => { throw tlsFailure(); } })).catch((e) => e);
    expect(err).toBeInstanceOf(GangwayError); expect(err.code).toBe("ANCHOR_UNREACHABLE");
    expect(err.message).toContain("tls: UNABLE_TO_GET_ISSUER_CERT_LOCALLY");
    expect(err.details).toMatchObject({ failureKind: "tls", causeCode: "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", host: "anchor.example", path: "/.well-known/stellar.toml" });
    expect(err.details.hint).toMatch(/use-system-ca|NODE_EXTRA_CA_CERTS/); expect(err.details.hint).toMatch(/never disables certificate checks/);
  });
  it("stellar.toml HTTP error -> ANCHOR_BAD_RESPONSE with the status (not 'unreachable')", async () => {
    const err = await discoverCapabilities(anchor, fake({ toml: () => new Response("no", { status: 503 }) })).catch((e) => e);
    expect(err.code).toBe("ANCHOR_BAD_RESPONSE"); expect(err.details).toMatchObject({ httpStatus: 503 });
  });
  it("/info network failure is reported per-capability instead of failing discovery", async () => {
    const { capabilities: c } = await discoverCapabilities(anchor, fake({ info: () => { throw dnsFailure(); } }));
    expect(c.sep24).toMatchObject({ supported: "unknown", evidence: { status: "network_failure", failure: { kind: "dns", code: "ENOTFOUND" } } });
    expect(c.auth.sep45.supported).toBe("yes");            // an unrelated capability is unaffected
    expect(() => requireWithdrawalCapabilities(c, anchor.assets[0]!, "sep45")).toThrow(/SEP-24 support could not be verified/);
  });
  it("/info HTTP failure", async () => {
    const { capabilities: c } = await discoverCapabilities(anchor, fake({ info: () => json({ error: "maintenance" }, 503) }));
    expect(c.sep24).toMatchObject({ supported: "unknown", evidence: { status: "http_failure", httpStatus: 503 } });
    expect(c.sep24.evidence.detail).toContain("maintenance");
  });
  it("/info 200 that is not JSON is an invalid response, NOT an empty (but valid) info document", async () => {
    const { capabilities: c } = await discoverCapabilities(anchor, fake({ info: () => new Response("<html>login</html>", { status: 200 }) }));
    expect(c.sep24).toMatchObject({ supported: "unknown", evidence: { status: "invalid_response" } });
    expect(c.assets[0]!.withdrawEnabled).toBe("unknown");
  });
  it("/info valid but asset withdraw disabled -> SEP-24 confirmed, asset unsupported", async () => {
    const { capabilities: c } = await discoverCapabilities(anchor, fake({ info: () => json({ withdraw: { SRT: { enabled: false } } }) }));
    expect(c.sep24.supported).toBe("yes"); expect(c.assets[0]!.withdrawEnabled).toBe("no");
    expect(() => requireWithdrawalCapabilities(c, anchor.assets[0]!, "sep45")).toThrow(/withdrawals enabled/);
  });
  it("SEP-45 endpoint advertised but answering 500 is NOT supported, yet the real wallet attempt is still allowed", async () => {
    const { capabilities: c } = await discoverCapabilities(anchor, fake({ sep45: () => json({ error: "boom" }, 500) }));
    expect(c.auth.sep45).toMatchObject({ supported: "unknown", evidence: { status: "http_failure", httpStatus: 500 } });
    expect(() => requireWithdrawalCapabilities(c, anchor.assets[0]!, "sep45")).not.toThrow();
  });
  it("SEP-45 challenge signed by a different key is rejected as invalid_response", async () => {
    const { capabilities: c } = await discoverCapabilities(anchor, fake({ sep45: async (u) => json({ authorization_entries: (await makeChallenge({ server: Keypair.random(), client: u.searchParams.get("account")! })).b64 }) }));
    expect(c.auth.sep45).toMatchObject({ supported: "unknown", evidence: { status: "invalid_response" } });
  });
  it("SEP-45 challenge for the wrong web-auth contract is rejected", async () => {
    const { capabilities: c } = await discoverCapabilities(anchor, fake({ sep45: async (u) => json({ authorization_entries: (await makeChallenge({ server: serverKey, client: u.searchParams.get("account")!, contract: OTHER_CONTRACT })).b64 }) }));
    expect(c.auth.sep45.evidence.status).toBe("invalid_response");
  });
  it("a redirect to a foreign origin is a refused redirect, reported with its target", async () => {
    const err = await discoverCapabilities(anchor, fake({ toml: () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/stellar.toml" } }) })).catch((e) => e);
    expect(err.code).toBe("ANCHOR_UNREACHABLE"); expect(err.details).toMatchObject({ failureKind: "redirect", redirectTo: "https://elsewhere.example/stellar.toml" });
  });
});

describe("capability cache (real code path: global fetch, no injected fetchImpl)", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("does not pin a transient failure, and does cache a confirmed result", async () => {
    let infoCalls = 0;
    const base = fake();
    vi.stubGlobal("fetch", (async (input: URL | string, init?: RequestInit) => {
      const u = new URL(String(input));
      if (u.pathname === "/sep24/info" && ++infoCalls <= 2) throw dnsFailure(); // fails the first attempt AND its single retry
      return base(u, init);
    }) as typeof fetch);
    const first = await getCapabilities(anchor);  expect(first.capabilities.sep24.supported).toBe("unknown");   // failed probe (after its one retry): not cached
    const second = await getCapabilities(anchor); expect(second.capabilities.sep24.supported).toBe("yes");      // retried immediately, now confirmed
    const callsAfterSecond = infoCalls;
    await getCapabilities(anchor);                expect(infoCalls).toBe(callsAfterSecond);                      // confirmed result is served from cache
  });
});
