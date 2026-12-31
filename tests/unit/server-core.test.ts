import { describe, it, expect } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { applyTransition, checkTransition } from "../../src/domain/state-machine/transition-guards";
import { STATES, TRANSITIONS, TERMINAL, type OperationSnapshot, type WithdrawalState } from "../../src/domain/state-machine/withdrawal-state";
import { signOperation, verifyOperation } from "../../src/server/withdrawals/operation-token";
import { diagnoseRelay } from "../../src/domain/recovery/recovery-policy";
import { redact, redactString } from "../../src/server/security/redaction";
import { IdempotencyStore } from "../../src/server/security/idempotency";
import { RateLimiter } from "../../src/server/security/rate-limit";
import { loadEnv } from "../../src/server/config/environment";
import { loadAnchors } from "../../src/server/config/anchors";
import { logger, setLogSink } from "../../src/server/observability/logger";
import { normalizeCapabilities } from "../../src/server/anchors/capability-discovery";
import { envSource, issuer, WALLET, relayKp, anchorDest, serverKey } from "../fixtures/world";
import { WEB_AUTH_CONTRACT } from "../fixtures/sep45";

const instructions = { anchorTransactionId: "t", anchorAccount: anchorDest, amount: "25", memoType: "id" as const, memo: "1", asset: { code: "SRT", issuer }, amountDiffersFromRequest: false, validatedAt: "x" };
const base = (state: WithdrawalState, over: Partial<OperationSnapshot> = {}): OperationSnapshot => ({
  v: 1, id: "A".repeat(24), anchorId: "fx-anchor", wallet: WALLET, relay: relayKp.publicKey(), asset: { code: "SRT", issuer },
  requestedAmount: "25", anchorTransactionId: "t", state, seq: 0, createdAt: "2026-12-22T00:00:00Z", exp: 4_000_000_000, evidence: {}, history: [], ...over,
});
const H = "a".repeat(64);

describe("state machine", () => {
  it("every state has a defined node and terminal states have no exits", () => {
    for (const s of STATES) expect(TRANSITIONS.has(s)).toBe(true);
    for (const t of TERMINAL) expect(checkTransition(base(t), { to: "MANUAL_REVIEW_REQUIRED" }).ok).toBe(false);
  });
  it("forbids skipping the user review / funding steps", () => {
    for (const to of ["RELAY_READY", "SMART_WALLET_TRANSFER_SUBMITTED", "RELAY_FUNDED", "ANCHOR_PAYMENT_SUBMITTED", "ANCHOR_PAYMENT_CONFIRMED", "COMPLETE", "SWEPT"] as const)
      expect(checkTransition(base("ANCHOR_WITHDRAWAL_CREATED"), { to }).ok).toBe(false);
  });
  it("requires instructions before review and relay transfer", () => {
    expect(checkTransition(base("ANCHOR_WITHDRAWAL_CREATED"), { to: "USER_REVIEW_REQUIRED" }).ok).toBe(false);
    expect(checkTransition(base("ANCHOR_WITHDRAWAL_CREATED", { instructions }), { to: "USER_REVIEW_REQUIRED" }).ok).toBe(true);
  });
  it("RELAY_FUNDED needs a verified balance covering the instructed amount", () => {
    const op = base("SMART_WALLET_TRANSFER_SUBMITTED", { instructions });
    expect(checkTransition(op, { to: "RELAY_FUNDED" }).ok).toBe(false);
    expect(checkTransition(op, { to: "RELAY_FUNDED", evidence: { relayAssetBalance: "24.9999999" } }).ok).toBe(false);
    expect(checkTransition(op, { to: "RELAY_FUNDED", evidence: { relayAssetBalance: "25.0000000" } }).ok).toBe(true);
  });
  it("payment confirmation needs a hash; COMPLETE needs anchor completion, hash and an empty relay", () => {
    const op = base("ANCHOR_PAYMENT_CONFIRMED", { instructions });
    expect(checkTransition(base("ANCHOR_PAYMENT_SUBMITTED", { instructions }), { to: "ANCHOR_PAYMENT_CONFIRMED" }).ok).toBe(false);
    expect(checkTransition(op, { to: "COMPLETE", evidence: { paymentTxHash: H } }).ok).toBe(false);
    expect(checkTransition(op, { to: "COMPLETE", evidence: { anchorStatus: "pending_anchor", paymentTxHash: H } }).ok).toBe(false);
    expect(checkTransition(op, { to: "COMPLETE", evidence: { anchorStatus: "completed", paymentTxHash: H, relayAssetBalance: "1" } }).ok).toBe(false);
    expect(checkTransition(op, { to: "COMPLETE", evidence: { anchorStatus: "completed", paymentTxHash: H, relayAssetBalance: "0.0000000" } }).ok).toBe(true);
  });
  it("cannot cancel once funds may be in the relay", () => {
    expect(checkTransition(base("RELAY_FUNDED", { instructions }), { to: "CANCELLED_BEFORE_FUNDING" }).ok).toBe(false);
    expect(checkTransition(base("USER_REVIEW_REQUIRED", { instructions }), { to: "CANCELLED_BEFORE_FUNDING" }).ok).toBe(true);
  });
  it("a timeout is not failure: it can return to processing", () => expect(TRANSITIONS.get("ANCHOR_TIMEOUT")!.has("ANCHOR_PROCESSING")).toBe(true));
  it("applyTransition bumps seq and appends history; illegal moves throw", () => {
    const n = applyTransition(base("DRAFT"), { to: "ANCHOR_CAPABILITIES_VERIFIED", now: new Date("2026-01-01T00:00:00Z") });
    expect(n.seq).toBe(1); expect(n.history.at(-1)).toEqual(["ANCHOR_CAPABILITIES_VERIFIED", "2026-01-01T00:00:00.000Z"]);
    expect(() => applyTransition(base("DRAFT"), { to: "COMPLETE" })).toThrow();
  });
});

describe("operation token", () => {
  const secret = "s".repeat(40);
  it("round-trips, rejects tampering, wrong secret and expiry", () => {
    const op = base("DRAFT"); const t = signOperation(op, secret);
    expect(verifyOperation(t, secret).id).toBe(op.id);
    const [v, b, m] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ ...op, state: "COMPLETE" })).toString("base64url");
    expect(() => verifyOperation(`${v}.${forged}.${m}`, secret)).toThrow(/signature/);
    expect(() => verifyOperation(t, "x".repeat(40))).toThrow();
    expect(() => verifyOperation(signOperation(base("DRAFT", { exp: 100 }), secret), secret, 200)).toThrow(/expired/);
    expect(() => verifyOperation(`${v}.${b}`, secret)).toThrow();
  });
  it("contains no secret material (only public addresses / ids)", () => {
    const t = signOperation(base("DRAFT"), secret);
    expect(Buffer.from(t.split(".")[1]!, "base64url").toString()).not.toMatch(/\bS[A-Z2-7]{55}\b/);
  });
});

describe("recovery policy", () => {
  const f = { relayExists: true, hasTrustline: true, relayAssetBalance: "25", state: "RELAY_FUNDED" as WithdrawalState, paymentConfirmed: false, vault: "unlocked" as const };
  it("funded, unpaid -> retry or sweep", () => expect(diagnoseRelay(f).actions).toEqual(["RETRY_PAYMENT", "SWEEP_TO_WALLET"]));
  it("never promises recovery without key material", () => {
    expect(diagnoseRelay({ ...f, vault: "missing" }).situation).toBe("RECOVERY_IMPOSSIBLE");
    expect(diagnoseRelay({ ...f, vault: "corrupt" }).actions).toEqual(["EXPLAIN_LIMITATION"]);
  });
  it("locked vault -> unlock first", () => expect(diagnoseRelay({ ...f, vault: "locked" }).actions).toEqual(["UNLOCK_VAULT"]));
  it("paid, empty, anchor pending -> wait", () =>
    expect(diagnoseRelay({ ...f, relayAssetBalance: "0", paymentConfirmed: true, state: "ANCHOR_PROCESSING" }).situation).toBe("PAID_ANCHOR_PENDING"));
  it("not funded", () => expect(diagnoseRelay({ ...f, relayAssetBalance: "0", state: "RELAY_READY" }).situation).toBe("NOT_FUNDED"));
  it("pending sweep blocks a second sweep", () => expect(diagnoseRelay({ ...f, sweepPending: true }).actions).toEqual(["WAIT_AND_REFRESH"]));
});

describe("redaction & logging", () => {
  it("redacts secrets by key and by shape", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJDMTIzIn0.abc123";
    const sk = Keypair.random().secret();
    const out = JSON.stringify(redact({ authorization: `Bearer ${jwt}`, note: `x ${jwt} y ${sk}`, nested: { recoveryCode: "abc", password: "p" }, memo: "424242" }));
    expect(out).not.toContain(jwt); expect(out).not.toContain(sk); expect(out).not.toContain('"abc"'); expect(out).toContain("424242");
  });
  it("logger never emits secrets", () => {
    const lines: string[] = []; setLogSink((l) => lines.push(l));
    const sk = Keypair.random().secret();
    logger.info("test", { token: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJDMTIzIn0.abc123", detail: `secret ${sk}` });
    expect(lines.join("")).not.toContain(sk); expect(lines.join("")).not.toContain("eyJhbGci");
    setLogSink((l) => process.stdout.write(l + "\n"));
  });
  it("redactString handles operation tokens", () => expect(redactString("v1." + "a".repeat(30) + "." + "b".repeat(30))).toBe("[REDACTED]"));
});

describe("idempotency & rate limiting", () => {
  it("runs side effects once per key; rejects key reuse with a different request; does not cache failures", async () => {
    const s = new IdempotencyStore(); let n = 0;
    const run = () => s.run("x", "key-12345678", { a: 1 }, async () => ++n);
    expect(await Promise.all([run(), run()])).toEqual([1, 1]); expect(n).toBe(1);
    await expect(s.run("x", "key-12345678", { a: 2 }, async () => 9)).rejects.toThrow(/different request/);
    await expect(s.run("x", "bad", {}, async () => 1)).rejects.toThrow(/Idempotency-Key/);
    let tries = 0;
    await expect(s.run("x", "key-fail-1234", {}, async () => { tries++; throw new Error("boom"); })).rejects.toThrow();
    expect(await s.run("x", "key-fail-1234", {}, async () => ++tries)).toBe(2);
  });
  it("limits per window", () => {
    let t = 0; const r = new RateLimiter(2, 1000, () => t);
    expect([r.allow("a"), r.allow("a"), r.allow("a"), r.allow("b")]).toEqual([true, true, false, true]);
    t = 1001; expect(r.allow("a")).toBe(true);
  });
});

describe("environment: testnet-only guard", () => {
  it("accepts the testnet config", () => expect(loadEnv(envSource()).STELLAR_NETWORK).toBe("testnet"));
  it.each([
    ["mainnet network", { STELLAR_NETWORK: "mainnet" }],
    ["public passphrase", { STELLAR_NETWORK_PASSPHRASE: "Public Global Stellar Network ; September 2015" }],
    ["mainnet horizon", { STELLAR_HORIZON_URL: "https://horizon.stellar.org" }],
    ["mainnet explorer", { STELLAR_EXPLORER_BASE_URL: "https://stellar.expert/explorer/public" }],
    ["http rpc", { STELLAR_SOROBAN_RPC_URL: "http://soroban-testnet.stellar.org" }],
    ["short secret", { OPERATION_TOKEN_SECRET: "short" }],
  ])("rejects %s", (_n, over) => expect(() => loadEnv(envSource(over as Record<string, string>))).toThrow());
  it("anchor registry rejects missing domain/assets and non-https extra origins", () => {
    expect(() => loadAnchors(envSource({ ANCHOR_FX_ANCHOR_DOMAIN: "" }))).toThrow();
    expect(() => loadAnchors(envSource({ ANCHOR_FX_ANCHOR_ASSETS: "SRT" }))).toThrow();
    expect(() => loadAnchors(envSource({ ANCHOR_FX_ANCHOR_EXTRA_ORIGINS: "http://evil.example" }))).toThrow();
    expect(loadAnchors(envSource())[0]!.allowedOrigins).toEqual(["https://anchor.example"]);
  });
});

describe("capability normalisation", () => {
  const anchor = loadAnchors(envSource())[0]!;
  const toml = { NETWORK_PASSPHRASE: "Test SDF Network ; September 2015", SIGNING_KEY: serverKey.publicKey(), TRANSFER_SERVER_SEP0024: "https://anchor.example/sep24", CURRENCIES: [{ code: "SRT", issuer }] };
  it("never infers a capability from absence", () => {
    const c = normalizeCapabilities(anchor, toml, { withdraw: { SRT: { enabled: true } } });
    expect(c.sep24.supported).toBe("yes"); expect(c.auth.sep45.supported).toBe("unknown"); expect(c.auth.sep10.supported).toBe("unknown");
    expect(c.assets[0]).toMatchObject({ inToml: "yes", withdrawEnabled: "yes" });
  });
  it("needs both endpoint and contract id for SEP-45, and an advertised URL alone is never 'supported'", () => {
    const e = { ...toml, WEB_AUTH_FOR_CONTRACTS_ENDPOINT: "https://anchor.example/sep45/auth" };
    const half = normalizeCapabilities(anchor, e, undefined).auth.sep45;
    expect(half.supported).toBe("unknown"); expect(half.evidence.status).toBe("not_advertised");
    const advertised = normalizeCapabilities(anchor, { ...e, WEB_AUTH_CONTRACT_ID: WEB_AUTH_CONTRACT }, undefined).auth.sep45;
    expect(advertised.supported).toBe("unknown");              // regression: used to be "yes" from stellar.toml alone
    expect(advertised.evidence.status).toBe("inconclusive");
    const confirmed = normalizeCapabilities(anchor, { ...e, WEB_AUTH_CONTRACT_ID: WEB_AUTH_CONTRACT }, undefined, new Date(), { sep45: { status: "confirmed", detail: "ok" } }).auth.sep45;
    expect(confirmed.supported).toBe("yes");
  });
  it("SEP-24 is only 'yes' once /info was actually obtained and valid", () => {
    expect(normalizeCapabilities(anchor, toml, undefined).sep24).toMatchObject({ supported: "unknown", evidence: { status: "inconclusive" } });
    expect(normalizeCapabilities(anchor, toml, "garbage").sep24).toMatchObject({ supported: "unknown", evidence: { status: "invalid_response" } });
    expect(normalizeCapabilities(anchor, toml, { withdraw: { SRT: { enabled: true } } }).sep24.supported).toBe("yes");
  });
  it("ignores endpoints outside the allowlist and flags issuer mismatch", () => {
    const c = normalizeCapabilities(anchor, { ...toml, TRANSFER_SERVER_SEP0024: "https://evil.example/sep24", CURRENCIES: [{ code: "SRT", issuer: relayKp.publicKey() }] }, undefined);
    expect(c.sep24.supported).toBe("unknown"); expect(c.assets[0]!.inToml).toBe("no"); expect(c.warnings.join()).toMatch(/outside the allowlisted/);
  });
  it("flags non-testnet anchors", () => expect(normalizeCapabilities(anchor, { ...toml, NETWORK_PASSPHRASE: "Public Global Stellar Network ; September 2015" }, undefined).network).toBe("no"));
});
