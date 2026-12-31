// INTEGRATION (FIXTURES): drives the real service code against an in-memory fake anchor and fake Horizon.
// These do NOT prove the real anchor behaves this way. Live verification is a separate, manual step.
import { describe, it, expect, beforeEach } from "vitest";
import { GangwayError } from "../../src/domain/errors/errors";
import { createWithdrawal, refreshWithdrawal, verifyRelay, verifyPayment, verifySweepEvidence, applyEvent, MIN_RELAY_XLM, type OperationView } from "../../src/server/withdrawals/withdrawal-service";
import { makeWorld, jwtFor, WALLET, relayKp, anchorDest, issuer, hex, paymentTx, NOW, type World } from "../fixtures/world";

let w: World;
const JWT = () => jwtFor(WALLET);
const input = { anchorId: "fx-anchor", walletAddress: WALLET, relayAddress: relayKp.publicKey(), assetCode: "SRT", amount: "25", authMethod: "sep45" as const };

async function expectCode(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof GangwayError && e.code === code);
}
const ready = { id: "anchor-tx-1", kind: "withdrawal", status: "pending_user_transfer_start", amount_in: "25", amount_in_asset: "", withdraw_anchor_account: "", withdraw_memo: "424242", withdraw_memo_type: "id" };
function setReady(over: Record<string, unknown> = {}) {
  w.anchorTx = { ...ready, amount_in_asset: `stellar:SRT:${issuer}`, withdraw_anchor_account: anchorDest, ...over };
}
async function toReview(): Promise<OperationView> {
  const c = await createWithdrawal(w.deps, input, JWT());
  setReady();
  return refreshWithdrawal(w.deps, c.operationId, c.operationToken, JWT());
}
async function toFunded(): Promise<OperationView> {
  const r = await toReview();
  w.accounts.set(relayKp.publicKey(), { native: "10000.0000000", asset: "0", trustline: true });
  const ok = await verifyRelay(w.deps, r.operationId, r.operationToken, { phase: "ready" });
  w.accounts.set(relayKp.publicKey(), { native: "10000.0000000", asset: "25.0000000", trustline: true });
  return verifyRelay(w.deps, r.operationId, ok.operationToken, { phase: "funded" });
}

beforeEach(() => { w = makeWorld(); });

describe("create", () => {
  it("initiates SEP-24 with the relay as payment source and returns a validated interactive url", async () => {
    const c = await createWithdrawal(w.deps, input, JWT());
    expect(c.state).toBe("ANCHOR_WITHDRAWAL_CREATED");
    expect(c.interactiveUrl).toBe("https://anchor.example/sep24/interactive?id=anchor-tx-1");
    const call = w.anchorCalls.find((x) => x.url.includes("withdraw/interactive"))!;
    const body = JSON.parse(call.body!);
    expect(body.account).toBe(relayKp.publicKey());
    expect(body.asset_code).toBe("SRT"); expect(body.asset_issuer).toBe(issuer); expect(body.amount).toBe("25");
    expect(c.history.map((h) => h[0])).toEqual(["DRAFT", "ANCHOR_CAPABILITIES_VERIFIED", "AUTHENTICATED", "ANCHOR_WITHDRAWAL_CREATED"]);
    expect(c.relayExposed).toBe(false);
  });
  it("refuses a token issued for another wallet", async () => expectCode(createWithdrawal(w.deps, input, jwtFor("CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC")), "UNAUTHENTICATED"));
  it("refuses an expired token", async () => expectCode(createWithdrawal(w.deps, input, jwtFor(WALLET, 1)), "UNAUTHENTICATED"));
  it("refuses unconfigured assets", async () => expectCode(createWithdrawal(w.deps, { ...input, assetCode: "USDC" }, JWT()), "ASSET_NOT_ALLOWED"));
  it("enforces the testnet cap and anchor limits", async () => {
    await expectCode(createWithdrawal(w.deps, { ...input, amount: "1001" }, JWT()), "AMOUNT_OUT_OF_BOUNDS");
    await expectCode(createWithdrawal(w.deps, { ...input, amount: "600" }, JWT()), "AMOUNT_OUT_OF_BOUNDS");
    await expectCode(createWithdrawal(w.deps, { ...input, amount: "0.5" }, JWT()), "AMOUNT_OUT_OF_BOUNDS");
  });
  it("stops (no anchor withdrawal call) when withdrawals are not enabled for the asset", async () => {
    w.anchorInfoEnabled = false;
    await expectCode(createWithdrawal(w.deps, input, JWT()), "CAPABILITY_UNSUPPORTED");
    expect(w.anchorCalls.some((c) => c.url.includes("withdraw/interactive"))).toBe(false);
  });
  it("rejects relay == wallet", async () => expectCode(createWithdrawal(w.deps, { ...input, relayAddress: WALLET }, JWT()), "BAD_REQUEST"));
});

describe("instructions (pending_user_transfer_start)", () => {
  it("stays put while the anchor is incomplete", async () => {
    const c = await createWithdrawal(w.deps, input, JWT());
    const r = await refreshWithdrawal(w.deps, c.operationId, c.operationToken, JWT());
    expect(r.state).toBe("ANCHOR_WITHDRAWAL_CREATED"); expect(r.instructions).toBeUndefined();
  });
  it("moves to review with validated, exact instructions", async () => {
    const r = await toReview();
    expect(r.state).toBe("USER_REVIEW_REQUIRED");
    expect(r.instructions).toMatchObject({ anchorAccount: anchorDest, amount: "25", memo: "424242", memoType: "id", amountDiffersFromRequest: false });
  });
  it("flags an anchor-changed amount for explicit review", async () => {
    const c = await createWithdrawal(w.deps, input, JWT()); setReady({ amount_in: "20" });
    const r = await refreshWithdrawal(w.deps, c.operationId, c.operationToken, JWT());
    expect(r.instructions?.amountDiffersFromRequest).toBe(true);
  });
  const bad: [string, Record<string, unknown>, string][] = [
    ["destination is the relay", { withdraw_anchor_account: relayKp.publicKey() }, "INSTRUCTIONS_INVALID"],
    ["destination is a contract", { withdraw_anchor_account: WALLET }, "INSTRUCTIONS_INVALID"],
    ["missing memo", { withdraw_memo: null }, "INSTRUCTIONS_INVALID"],
    ["unknown memo type", { withdraw_memo_type: "return" }, "INSTRUCTIONS_INVALID"],
    ["oversize text memo", { withdraw_memo_type: "text", withdraw_memo: "x".repeat(29) }, "INSTRUCTIONS_INVALID"],
    ["wrong asset", { amount_in_asset: "stellar:USDC:" + issuer }, "INSTRUCTIONS_INVALID"],
    ["amount over cap", { amount_in: "5000" }, "AMOUNT_OUT_OF_BOUNDS"],
    ["bad amount", { amount_in: "1e3" }, "INSTRUCTIONS_INVALID"],
    ["deadline passed", { user_action_required_by: "2026-12-22T11:00:00Z" }, "INSTRUCTIONS_INVALID"],
    ["not a withdrawal", { kind: "deposit" }, "INSTRUCTIONS_INVALID"],
  ];
  it.each(bad)("rejects: %s", async (_n, over, code) => {
    const c = await createWithdrawal(w.deps, input, JWT()); setReady(over);
    await expectCode(refreshWithdrawal(w.deps, c.operationId, c.operationToken, JWT()), code);
  });
  it("fails closed if the anchor changes instructions after review began", async () => {
    const r = await toReview(); setReady({ withdraw_memo: "999999" });
    await expectCode(refreshWithdrawal(w.deps, r.operationId, r.operationToken, JWT()), "INSTRUCTIONS_INVALID");
  });
  it("rejects a tampered operation token and a mismatched id", async () => {
    const r = await toReview();
    await expectCode(refreshWithdrawal(w.deps, r.operationId, r.operationToken.slice(0, -2) + "xx", JWT()), "INVALID_OPERATION_TOKEN");
    await expectCode(refreshWithdrawal(w.deps, "some-other-operation-id", r.operationToken, JWT()), "OPERATION_MISMATCH");
  });
});

describe("relay + payment", () => {
  it("will not mark the relay ready without account/trustline/reserve", async () => {
    const r = await toReview();
    await expectCode(verifyRelay(w.deps, r.operationId, r.operationToken, { phase: "ready" }), "RELAY_NOT_READY");
    w.accounts.set(relayKp.publicKey(), { native: "10000", asset: "0", trustline: false });
    await expectCode(verifyRelay(w.deps, r.operationId, r.operationToken, { phase: "ready" }), "RELAY_NOT_READY");
    w.accounts.set(relayKp.publicKey(), { native: "1.0000000", asset: "0", trustline: true });
    await expectCode(verifyRelay(w.deps, r.operationId, r.operationToken, { phase: "ready" }), "RELAY_NOT_READY");
    expect(MIN_RELAY_XLM).toBe("2.5000000");
  });
  it("cannot reach RELAY_FUNDED with an unfunded relay (no skipping)", async () => {
    const r = await toReview();
    w.accounts.set(relayKp.publicKey(), { native: "10000", asset: "0", trustline: true });
    const rr = await verifyRelay(w.deps, r.operationId, r.operationToken, { phase: "ready" });
    const f = await verifyRelay(w.deps, rr.operationId, rr.operationToken, { phase: "funded" }).catch((e) => e);
    expect(f).toBeInstanceOf(GangwayError);
  });
  it("verifies the exact payment and confirms it", async () => {
    const f = await toFunded(); expect(f.state).toBe("RELAY_FUNDED");
    w.accounts.set(relayKp.publicKey(), { native: "9999", asset: "0", trustline: true });
    const h = hex("a"); const p = paymentTx(); p.tx.hash = h; w.horizonTx.set(h, p);
    const v = await verifyPayment(w.deps, f.operationId, f.operationToken, h);
    expect(v.verified).toBe(true); expect(v.state).toBe("ANCHOR_PAYMENT_CONFIRMED"); expect(v.evidence.paymentTxHash).toBe(h);
    // idempotent replay
    const again = await verifyPayment(w.deps, v.operationId, v.operationToken, h);
    expect(again.state).toBe("ANCHOR_PAYMENT_CONFIRMED");
  });
  const altered: [string, Parameters<typeof paymentTx>[0], string][] = [
    ["wrong memo", { memo: "424243" }, "WRONG_MEMO"], ["wrong memo type", { memoType: "text" }, "WRONG_MEMO_TYPE"],
    ["wrong amount", { amount: "24.9999999" }, "WRONG_AMOUNT"], ["wrong destination", { dest: relayKp.publicKey() }, "WRONG_DESTINATION"],
  ];
  it.each(altered)("does not confirm a payment with %s", async (_n, over, reason) => {
    const f = await toFunded(); const h = hex("b"); const p = paymentTx(over); p.tx.hash = h; w.horizonTx.set(h, p);
    const v = await verifyPayment(w.deps, f.operationId, f.operationToken, h);
    expect(v.verified).toBe(false); if (!v.verified) expect(v.reason).toBe(reason);
    expect(v.state).toBe("RELAY_FUNDED");
  });
  it("records a failed on-chain payment as PAYMENT_FAILED", async () => {
    const f = await toFunded(); const h = hex("c"); const p = paymentTx({ ok: false }); p.tx.hash = h; w.horizonTx.set(h, p);
    expect((await verifyPayment(w.deps, f.operationId, f.operationToken, h)).state).toBe("PAYMENT_FAILED");
  });
  it("reports an unknown hash as not found, without changing state", async () => {
    const f = await toFunded();
    await expectCode(verifyPayment(w.deps, f.operationId, f.operationToken, hex("d")), "TX_NOT_FOUND");
  });
  it("rejects payments submitted before the operation existed", async () => {
    const f = await toFunded(); const h = hex("e"); const p = paymentTx({ at: "2026-12-01T00:00:00Z" }); p.tx.hash = h; w.horizonTx.set(h, p);
    await expectCode(verifyPayment(w.deps, f.operationId, f.operationToken, h), "TX_VERIFICATION_FAILED");
  });
});

describe("anchor status and completion", () => {
  async function paid(leftover = "0") {
    const f = await toFunded(); const h = hex("a"); const p = paymentTx(); p.tx.hash = h; w.horizonTx.set(h, p);
    w.accounts.set(relayKp.publicKey(), { native: "9999", asset: leftover, trustline: true });
    return verifyPayment(w.deps, f.operationId, f.operationToken, h);
  }
  it("an on-chain payment alone is never COMPLETE", async () => {
    const v = await paid(); expect(v.state).toBe("ANCHOR_PAYMENT_CONFIRMED");
    w.anchorTx = { ...w.anchorTx, status: "pending_anchor" };
    const r = await refreshWithdrawal(w.deps, v.operationId, v.operationToken, JWT());
    expect(r.state).toBe("ANCHOR_PROCESSING");
  });
  it("completes only when the anchor says completed", async () => {
    const v = await paid(); w.anchorTx = { ...w.anchorTx, status: "completed" };
    const r = await refreshWithdrawal(w.deps, v.operationId, v.operationToken, JWT());
    expect(r.state).toBe("COMPLETE");
  });
  it("does not complete while the relay still holds funds, and requires a sweep review", async () => {
    const v = await paid("5.0000000"); expect(v.state).toBe("SWEEP_REVIEW_REQUIRED");
    w.anchorTx = { ...w.anchorTx, status: "completed" };
    const r = await refreshWithdrawal(w.deps, v.operationId, v.operationToken, JWT());
    expect(r.state).toBe("SWEEP_REVIEW_REQUIRED");
  });
  it("verifies a sweep, then completes", async () => {
    const v = await paid("5.0000000");
    const h = hex("f");
    w.horizonTx.set(h, {
      tx: { hash: h, successful: true, source_account: relayKp.publicKey(), memo_type: "none", ledger: 12, created_at: NOW.toISOString(), operation_count: 1 },
      ops: [{ type: "invoke_host_function", source_account: relayKp.publicKey(), asset_balance_changes: [{ type: "transfer", from: relayKp.publicKey(), to: WALLET, amount: "5.0000000", asset_type: "credit_alphanum4", asset_code: "SRT", asset_issuer: issuer }] }],
    });
    w.accounts.set(relayKp.publicKey(), { native: "9998", asset: "0.0000000", trustline: true });
    const s = await verifySweepEvidence(w.deps, v.operationId, v.operationToken, h);
    expect(s.verified).toBe(true); expect(s.state).toBe("SWEPT");
    w.anchorTx = { ...w.anchorTx, status: "completed" };
    expect((await refreshWithdrawal(w.deps, s.operationId, s.operationToken, JWT())).state).toBe("COMPLETE");
  });
  it("rejects a sweep to the wrong destination or above the approved balance", async () => {
    const v = await paid("5.0000000"); const h = hex("9");
    const mk = (to: string, amount: string) => w.horizonTx.set(h, {
      tx: { hash: h, successful: true, source_account: relayKp.publicKey(), memo_type: "none", ledger: 12, created_at: NOW.toISOString(), operation_count: 1 },
      ops: [{ type: "invoke_host_function", source_account: relayKp.publicKey(), asset_balance_changes: [{ type: "transfer", from: relayKp.publicKey(), to, amount, asset_type: "credit_alphanum4", asset_code: "SRT", asset_issuer: issuer }] }],
    });
    mk(anchorDest, "5"); expect((await verifySweepEvidence(w.deps, v.operationId, v.operationToken, h)).verified).toBe(false);
    mk(WALLET, "5.0000001"); expect((await verifySweepEvidence(w.deps, v.operationId, v.operationToken, h)).verified).toBe(false);
  });
  it("anchor failure statuses end in ANCHOR_REJECTED", async () => {
    const c = await createWithdrawal(w.deps, input, JWT()); w.anchorTx = { ...w.anchorTx, status: "expired" };
    expect((await refreshWithdrawal(w.deps, c.operationId, c.operationToken, JWT())).state).toBe("ANCHOR_REJECTED");
  });
});

describe("events and rescue", () => {
  it("CANCEL is allowed before funding but not once the relay is funded", async () => {
    const r = await toReview();
    expect((await applyEvent(w.deps, r.operationId, r.operationToken, "CANCEL")).state).toBe("CANCELLED_BEFORE_FUNDING");
    const f = await toFunded();
    await expectCode(applyEvent(w.deps, f.operationId, f.operationToken, "CANCEL"), "ILLEGAL_TRANSITION");
  });
  it("RESCUE_START requires funds actually in the relay", async () => {
    const f = await toFunded();
    expect((await applyEvent(w.deps, f.operationId, f.operationToken, "RESCUE_START")).state).toBe("RESCUE_REQUIRED");
    const r2 = await toReview();
    w.accounts.set(relayKp.publicKey(), { native: "10000", asset: "0", trustline: true });
    await expectCode(applyEvent(w.deps, r2.operationId, r2.operationToken, "RESCUE_START"), "RELAY_NOT_READY");
  });
  it("RESCUE_START works from a pre-funding state when on-chain evidence shows the relay holds funds", async () => {
    const r3 = await toReview();
    w.accounts.set(relayKp.publicKey(), { native: "10000", asset: "25.0000000", trustline: true });
    expect((await applyEvent(w.deps, r3.operationId, r3.operationToken, "RESCUE_START")).state).toBe("RESCUE_REQUIRED");
  });
  it("a rescue sweep ends in RESCUED once the relay is empty", async () => {
    const f = await toFunded();
    const rr = await applyEvent(w.deps, f.operationId, f.operationToken, "RESCUE_START");
    const h = hex("7");
    w.horizonTx.set(h, {
      tx: { hash: h, successful: true, source_account: relayKp.publicKey(), memo_type: "none", ledger: 13, created_at: NOW.toISOString(), operation_count: 1 },
      ops: [{ type: "invoke_host_function", source_account: relayKp.publicKey(), asset_balance_changes: [{ type: "transfer", from: relayKp.publicKey(), to: WALLET, amount: "25.0000000", asset_type: "credit_alphanum4", asset_code: "SRT", asset_issuer: issuer }] }],
    });
    w.accounts.set(relayKp.publicKey(), { native: "9998", asset: "0.0000000", trustline: true });
    const s = await verifySweepEvidence(w.deps, rr.operationId, rr.operationToken, h);
    expect(s.state).toBe("RESCUED");
  });
});
