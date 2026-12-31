import { Buffer } from "buffer";
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { GangwayError } from "../../domain/errors/errors";
import { toStroopsStrict } from "../../domain/amounts";
import { buildSweepTx } from "./relay-tx";
import { submitPersisted, type SubmitResult } from "./persisted-submit";
import type { OperationStore } from "../storage/operation-store";
import type { Ports } from "../stellar/ports";

/**
 * Returns relay funds to the smart wallet with ONE narrowly-scoped Soroban call:
 * SAC `transfer(relay -> wallet, amount)` for the configured asset, sourced and signed by the relay.
 * No other operation, destination or contract is ever constructed here. The caller must have shown the user a
 * preview and obtained explicit confirmation; `amount` may never exceed the verified relay balance.
 */
export async function sweepToWallet(p: {
  ports: Ports; store: OperationStore; operationId: string; relay: Keypair;
  walletContract: string; asset: { code: string; issuer: string }; amount: string;
  sleep?: (ms: number) => Promise<void>;
}): Promise<SubmitResult> {
  const asset = new Asset(p.asset.code, p.asset.issuer);
  const bal = await p.ports.classic.balances(p.relay.publicKey(), p.asset);
  if (!bal || !bal.hasTrustline) throw new GangwayError("RELAY_NOT_READY", "Relay has no trustline for the asset");
  if (toStroopsStrict(p.amount) === 0n) throw new GangwayError("BAD_REQUEST", "Nothing to sweep");
  if (toStroopsStrict(p.amount) > toStroopsStrict(bal.asset)) throw new GangwayError("AMOUNT_OUT_OF_BOUNDS", "Sweep amount exceeds the verified relay balance");

  const result = await submitPersisted({
    store: p.store, operationId: p.operationId, slot: "signedSweep", sleep: p.sleep,
    lookup: (h) => p.ports.soroban.lookup(h), submit: (x) => p.ports.soroban.submit(x),
    build: async () => {
      const acct = await p.ports.soroban.getAccount(p.relay.publicKey());
      const prepared = await p.ports.soroban.prepare(buildSweepTx({ relay: acct, asset, walletContract: p.walletContract, amount: p.amount }));
      prepared.sign(p.relay);
      return { xdr: prepared.toXDR(), hash: Buffer.from(prepared.hash()).toString("hex"), maxTime: Number(prepared.timeBounds?.maxTime ?? 0) };
    },
  });
  await p.store.addTimeline(p.operationId, { event: `relay.sweep_${result.outcome.toLowerCase()}`, txHash: result.hash });
  return result;
}
