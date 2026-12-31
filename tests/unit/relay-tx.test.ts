import { describe, it, expect } from "vitest";
import { Account, Asset, Keypair, Transaction } from "@stellar/stellar-sdk";
import { buildAnchorPaymentTx, buildSweepTx } from "../../src/client/relay/relay-tx";
import { TESTNET_PASSPHRASE } from "../../src/shared/constants";

// FIXTURES: synthetic keys; asserts the shape of what we would ask the relay to sign.
const relayKp = Keypair.random();
const anchor = Keypair.random().publicKey();
const asset = new Asset("SRT", Keypair.random().publicKey());
const wallet = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

describe("buildAnchorPaymentTx", () => {
  it("contains exactly one payment with the exact memo", () => {
    const tx = buildAnchorPaymentTx({ relay: new Account(relayKp.publicKey(), "1"), anchor, asset, amount: "12.5", memoType: "id", memo: "987654321" });
    const rt = new Transaction(tx.toXDR(), TESTNET_PASSPHRASE);
    expect(rt.operations).toHaveLength(1);
    const op = rt.operations[0] as any;
    expect(op.type).toBe("payment");
    expect(op.destination).toBe(anchor);
    expect(op.amount).toBe("12.5000000");
    expect(op.asset.code).toBe("SRT");
    expect(rt.memo.type).toBe("id");
    expect(rt.memo.value).toBe("987654321");
  });
  it("encodes hash memos from base64", () => {
    const b64 = Buffer.alloc(32, 7).toString("base64");
    const tx = buildAnchorPaymentTx({ relay: new Account(relayKp.publicKey(), "1"), anchor, asset, amount: "1", memoType: "hash", memo: b64 });
    expect(Buffer.from(tx.memo.value as Buffer).equals(Buffer.alloc(32, 7))).toBe(true);
  });
});

describe("buildSweepTx", () => {
  it("is a single SAC transfer relay -> wallet, no memo", () => {
    const tx = buildSweepTx({ relay: new Account(relayKp.publicKey(), "1"), asset, walletContract: wallet, amount: "3.25" });
    const op = tx.operations[0] as any;
    expect(tx.operations).toHaveLength(1);
    expect(op.type).toBe("invokeHostFunction");
    expect(tx.memo.type).toBe("none");
    const inv = op.func.value; // stellar-sdk 17: class-based XDR, property accessors
    expect(String(inv.functionName)).toBe("transfer");
    expect(inv.args).toHaveLength(3);
  });
});
