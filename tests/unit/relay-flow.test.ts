// UNIT (FAKE PORTS): relay logic against an in-memory fake network. Not evidence of real-network behaviour.
import { describe, it, expect, beforeEach } from "vitest";
import { Account, Keypair, Transaction } from "@stellar/stellar-sdk";
import { instructionsDigest, payAnchor, prepareRelayAccount } from "../../src/client/relay/relay-payment";
import { sweepToWallet } from "../../src/client/relay/rescue-sweep";
import { submitPersisted } from "../../src/client/relay/persisted-submit";
import { MemoryStore, OperationStore } from "../../src/client/storage/operation-store";
import type { Ports, TxOutcome } from "../../src/client/stellar/ports";
import { TESTNET_PASSPHRASE } from "../../src/shared/constants";
import type { PaymentInstructions } from "../../src/domain/schemas/withdrawal";

const relay = Keypair.random(); const anchor = Keypair.random().publicKey(); const issuer = Keypair.random().publicKey();
const WALLET = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const ins: PaymentInstructions = { anchorTransactionId: "t1", anchorAccount: anchor, amount: "25", memoType: "text", memo: "m-42", asset: { code: "SRT", issuer }, amountDiffersFromRequest: false, validatedAt: "x" };
const noSleep = async () => {};

function fakePorts() {
  const st = { account: null as null | { native: string; asset: string; hasTrustline: boolean }, seq: 100, classicSubmitted: [] as string[], sorobanSubmitted: [] as string[],
    onChain: new Map<string, TxOutcome>(), friendbotCalls: 0, failSubmit: false, builds: 0, prepared: 0 };
  const ports: Ports = {
    classic: {
      async loadAccount(id) { st.builds++; return new Account(id, String(st.seq)); },
      async balances() { return st.account && { ...st.account }; },
      async submit(x) { if (st.failSubmit) throw new Error("network down"); st.classicSubmitted.push(x); const t = new Transaction(x, TESTNET_PASSPHRASE); st.onChain.set(Buffer.from(t.hash()).toString("hex"), "SUCCESS"); st.seq++; },
      async lookup(h) { return st.onChain.get(h) ?? "NOT_FOUND"; },
      async friendbot() { st.friendbotCalls++; st.account = { native: "10000", asset: "0", hasTrustline: false }; },
    },
    soroban: {
      async getAccount(id) { return new Account(id, String(st.seq)); },
      async prepare(tx) { st.prepared++; return tx; },
      async submit(x) { if (st.failSubmit) throw new Error("rpc down"); st.sorobanSubmitted.push(x); st.onChain.set(Buffer.from(new Transaction(x, TESTNET_PASSPHRASE).hash()).toString("hex"), "SUCCESS"); },
      async lookup(h) { return st.onChain.get(h) ?? "NOT_FOUND"; },
      async latestLedger() { return 1; }, async sacDeployed() { return true; },
    },
  };
  return { st, ports };
}
let store: OperationStore;
const ctx = () => ({ store, operationId: "op1", sleep: noSleep });
beforeEach(async () => {
  store = new OperationStore(new MemoryStore());
  await store.saveOperation({ id: "op1", anchorId: "a", wallet: WALLET, relay: relay.publicKey(), assetCode: "SRT", operationToken: "t", state: "RELAY_FUNDED", timeline: [], updatedAt: "" });
});

describe("prepareRelayAccount", () => {
  it("funds via friendbot then opens the trustline (only the relay signs)", async () => {
    const { st, ports } = fakePorts();
    const origSubmit = ports.classic.submit; ports.classic.submit = async (x) => { await origSubmit(x); st.account!.hasTrustline = true; };
    await prepareRelayAccount({ ...ctx(), ports, relay, asset: ins.asset });
    expect(st.friendbotCalls).toBe(1); expect(st.classicSubmitted).toHaveLength(1);
    const t = new Transaction(st.classicSubmitted[0]!, TESTNET_PASSPHRASE);
    expect(t.operations.map((o) => o.type)).toEqual(["changeTrust"]); expect(t.source).toBe(relay.publicKey());
  });
  it("does nothing when already prepared", async () => {
    const { st, ports } = fakePorts(); st.account = { native: "5", asset: "0", hasTrustline: true };
    await prepareRelayAccount({ ...ctx(), ports, relay, asset: ins.asset });
    expect(st.friendbotCalls).toBe(0); expect(st.classicSubmitted).toHaveLength(0);
  });
});

describe("payAnchor", () => {
  it("submits exactly one payment with the exact memo, destination, asset and amount", async () => {
    const { st, ports } = fakePorts(); st.account = { native: "100", asset: "25.0000000", hasTrustline: true };
    const r = await payAnchor({ ...ctx(), ports, relay, instructions: ins, confirmedDigest: await instructionsDigest(ins) });
    expect(r.outcome).toBe("SUCCESS");
    const t = new Transaction(st.classicSubmitted[0]!, TESTNET_PASSPHRASE); const op = t.operations[0] as any;
    expect(t.operations).toHaveLength(1); expect(op.type).toBe("payment"); expect(op.destination).toBe(anchor);
    expect(op.amount).toBe("25.0000000"); expect(op.asset.code).toBe("SRT"); expect(op.asset.issuer).toBe(issuer);
    expect(t.memo.type).toBe("text"); expect(new TextDecoder().decode(t.memo.value as Uint8Array)).toBe("m-42"); // SDK 17 exposes text memos as bytes expect(t.source).toBe(relay.publicKey());
  });
  it("refuses if instructions differ from what the user confirmed", async () => {
    const { st, ports } = fakePorts(); st.account = { native: "100", asset: "25", hasTrustline: true };
    const digest = await instructionsDigest(ins);
    await expect(payAnchor({ ...ctx(), ports, relay, instructions: { ...ins, memo: "evil" }, confirmedDigest: digest })).rejects.toMatchObject({ code: "INSTRUCTIONS_INVALID" });
    await expect(payAnchor({ ...ctx(), ports, relay, instructions: { ...ins, anchorAccount: Keypair.random().publicKey() }, confirmedDigest: digest })).rejects.toMatchObject({ code: "INSTRUCTIONS_INVALID" });
    expect(st.classicSubmitted).toHaveLength(0);
  });
  it("refuses when the relay is not funded or lacks a trustline", async () => {
    const { st, ports } = fakePorts(); const d = await instructionsDigest(ins);
    st.account = { native: "100", asset: "24.9999999", hasTrustline: true };
    await expect(payAnchor({ ...ctx(), ports, relay, instructions: ins, confirmedDigest: d })).rejects.toMatchObject({ code: "RELAY_NOT_READY" });
    st.account = { native: "100", asset: "0", hasTrustline: false };
    await expect(payAnchor({ ...ctx(), ports, relay, instructions: ins, confirmedDigest: d })).rejects.toMatchObject({ code: "RELAY_NOT_READY" });
  });
  it("persists the signed tx BEFORE submitting, so a crash cannot lose it", async () => {
    const { st, ports } = fakePorts(); st.account = { native: "100", asset: "25", hasTrustline: true }; st.failSubmit = true;
    await expect(payAnchor({ ...ctx(), ports, relay, instructions: ins, confirmedDigest: await instructionsDigest(ins) })).rejects.toThrow("network down");
    const saved = (await store.getOperation("op1"))!.signedPayment!;
    expect(saved.xdr).toBeTruthy(); expect(st.classicSubmitted).toHaveLength(0);
    // retry resubmits the IDENTICAL bytes: same hash, same sequence number
    st.failSubmit = false;
    const r = await payAnchor({ ...ctx(), ports, relay, instructions: ins, confirmedDigest: await instructionsDigest(ins) });
    expect(st.classicSubmitted).toEqual([saved.xdr]); expect(r.hash).toBe(saved.hash); expect(r.reusedPersisted).toBe(true);
  });
  it("never double-pays: a retry after success finds the tx on-chain and sends nothing", async () => {
    const { st, ports } = fakePorts(); st.account = { native: "100", asset: "25", hasTrustline: true };
    const d = await instructionsDigest(ins);
    const a = await payAnchor({ ...ctx(), ports, relay, instructions: ins, confirmedDigest: d });
    const b = await payAnchor({ ...ctx(), ports, relay, instructions: ins, confirmedDigest: d });
    expect(st.classicSubmitted).toHaveLength(1); expect(b.hash).toBe(a.hash);
  });
});

describe("submitPersisted expiry handling", () => {
  it("rebuilds only when the old tx is absent on-chain AND past its time bounds", async () => {
    const { ports } = fakePorts(); let built = 0;
    const base = { store, operationId: "op1", slot: "signedPayment" as const, lookup: ports.classic.lookup, submit: async () => {}, sleep: noSleep, timeoutMs: 1, pollMs: 1 };
    const mk = (tag: string, maxTime: number) => async () => { built++; return { xdr: tag, hash: tag.padEnd(64, "0"), maxTime }; };
    await submitPersisted({ ...base, nowSeconds: () => 1000, build: mk("first", 2000) }); expect(built).toBe(1);
    await submitPersisted({ ...base, nowSeconds: () => 1500, build: mk("second", 3000) }); expect(built).toBe(1);   // still valid: reuse
    await submitPersisted({ ...base, nowSeconds: () => 2500, build: mk("third", 4000) }); expect(built).toBe(2);   // expired: rebuild
    expect((await store.getOperation("op1"))!.signedPayment!.xdr).toBe("third");
  });
});

describe("sweepToWallet", () => {
  it("builds a single SAC transfer relay -> wallet and never exceeds the verified balance", async () => {
    const { st, ports } = fakePorts(); st.account = { native: "100", asset: "5.0000000", hasTrustline: true };
    await expect(sweepToWallet({ ...ctx(), ports, relay, walletContract: WALLET, asset: ins.asset, amount: "5.0000001" })).rejects.toMatchObject({ code: "AMOUNT_OUT_OF_BOUNDS" });
    await expect(sweepToWallet({ ...ctx(), ports, relay, walletContract: WALLET, asset: ins.asset, amount: "0" })).rejects.toBeTruthy();
    const r = await sweepToWallet({ ...ctx(), ports, relay, walletContract: WALLET, asset: ins.asset, amount: "5" });
    expect(r.outcome).toBe("SUCCESS");
    const t = new Transaction(st.sorobanSubmitted[0]!, TESTNET_PASSPHRASE);
    expect(t.operations).toHaveLength(1); expect(t.operations[0]!.type).toBe("invokeHostFunction"); expect(t.memo.type).toBe("none"); expect(t.source).toBe(relay.publicKey());
    expect(st.prepared).toBe(1);
  });
});
