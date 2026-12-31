import { Buffer } from "buffer";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { GangwayError } from "../../domain/errors/errors";
import type { PaymentInstructions } from "../../domain/schemas/withdrawal";
import { toStroopsStrict } from "../../domain/amounts";
import { buildAnchorPaymentTx, buildTrustlineTx } from "./relay-tx";
import { submitPersisted, type SubmitResult } from "./persisted-submit";
import type { OperationStore } from "../storage/operation-store";
import type { Ports } from "../stellar/ports";

/** Canonical digest of the instructions the user reviewed. Payment refuses to proceed if live instructions differ. */
export async function instructionsDigest(i: PaymentInstructions): Promise<string> {
  const canonical = JSON.stringify({ a: i.anchorAccount, m: i.amount, t: i.memoType, mm: i.memo, c: i.asset.code, i: i.asset.issuer, id: i.anchorTransactionId });
  const h = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Buffer.from(h).toString("hex");
}

interface Common { ports: Ports; store: OperationStore; operationId: string; sleep?: (ms: number) => Promise<void> }

/**
 * Creates the relay account on testnet (Friendbot, transparent and free) and opens the asset trustline.
 * Call only AFTER the user has reviewed the validated instructions.
 */
export async function prepareRelayAccount(p: Common & { relay: Keypair; asset: { code: string; issuer: string } }): Promise<void> {
  const { ports, relay, asset } = p;
  const sleep = p.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let bal = await ports.classic.balances(relay.publicKey(), asset);
  if (!bal) {
    await ports.classic.friendbot(relay.publicKey());
    await p.store.addTimeline(p.operationId, { event: "relay.account_funded_by_friendbot", detail: relay.publicKey() });
    for (let i = 0; i < 20 && !bal; i++) { await sleep(1500); bal = await ports.classic.balances(relay.publicKey(), asset); }
    if (!bal) throw new GangwayError("NETWORK_UNREACHABLE", "Relay account did not appear on the network");
  }
  if (!bal.hasTrustline) {
    const acct = await ports.classic.loadAccount(relay.publicKey());
    const tx = buildTrustlineTx(acct, new Asset(asset.code, asset.issuer));
    tx.sign(relay);
    await ports.classic.submit(tx.toXDR());
    const hash = Buffer.from(tx.hash()).toString("hex");
    for (let i = 0; i < 20; i++) {
      const o = await ports.classic.lookup(hash);
      if (o === "SUCCESS") break;
      if (o === "FAILED") throw new GangwayError("TX_VERIFICATION_FAILED", "Trustline transaction failed");
      await sleep(1500);
    }
    await p.store.addTimeline(p.operationId, { event: "relay.trustline_established", txHash: hash });
  }
}

/** Sends the exact anchor payment from the relay. Idempotent across retries and reloads (see submitPersisted). */
export async function payAnchor(p: Common & { relay: Keypair; instructions: PaymentInstructions; confirmedDigest: string }): Promise<SubmitResult> {
  const { ports, relay, instructions: ins } = p;
  if ((await instructionsDigest(ins)) !== p.confirmedDigest)
    throw new GangwayError("INSTRUCTIONS_INVALID", "Payment instructions differ from what the user confirmed; refusing to sign");
  const bal = await ports.classic.balances(relay.publicKey(), ins.asset);
  if (!bal || !bal.hasTrustline) throw new GangwayError("RELAY_NOT_READY", "Relay account or trustline is missing");
  if (toStroopsStrict(bal.asset) < toStroopsStrict(ins.amount)) throw new GangwayError("RELAY_NOT_READY", "Relay does not yet hold the amount to pay");

  const result = await submitPersisted({
    store: p.store, operationId: p.operationId, slot: "signedPayment", sleep: p.sleep,
    lookup: (h) => ports.classic.lookup(h), submit: (x) => ports.classic.submit(x),
    build: async () => {
      const acct = await ports.classic.loadAccount(relay.publicKey());
      const tx = buildAnchorPaymentTx({ relay: acct, anchor: ins.anchorAccount, asset: new Asset(ins.asset.code, ins.asset.issuer), amount: ins.amount, memoType: ins.memoType, memo: ins.memo });
      tx.sign(relay);
      return { xdr: tx.toXDR(), hash: Buffer.from(tx.hash()).toString("hex"), maxTime: Number(tx.timeBounds?.maxTime ?? 0) };
    },
  });
  await p.store.addTimeline(p.operationId, { event: `relay.payment_${result.outcome.toLowerCase()}`, txHash: result.hash });
  return result;
}
