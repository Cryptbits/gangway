import type { OperationStore, PersistedSigned } from "../storage/operation-store";
import type { TxOutcome } from "../stellar/ports";

export interface SignedTx { xdr: string; hash: string; maxTime: number }
export interface SubmitDeps {
  store: OperationStore;
  operationId: string;
  slot: "signedPayment" | "signedSweep";
  /** Builds and signs a fresh transaction. Only called when no still-valid signed transaction exists. */
  build: () => Promise<SignedTx>;
  submit: (xdr: string) => Promise<void>;
  lookup: (hash: string) => Promise<TxOutcome>;
  nowSeconds?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  pollMs?: number;
}
export interface SubmitResult { hash: string; outcome: Exclude<TxOutcome, "NOT_FOUND"> | "PENDING"; reusedPersisted: boolean }

/**
 * Duplicate-submission protection for client-side signing:
 *  1. A signed transaction is persisted BEFORE it is submitted.
 *  2. On any retry we first ask the network whether that hash already landed.
 *  3. If not, and the transaction's time bounds are still open, we resubmit the IDENTICAL bytes (same sequence
 *     number, so it can be applied at most once).
 *  4. Only when the time bounds have expired and the hash is absent do we build a new transaction.
 */
export async function submitPersisted(d: SubmitDeps): Promise<SubmitResult> {
  const now = d.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const op = await d.store.getOperation(d.operationId);
  if (!op) throw new Error(`unknown operation ${d.operationId}`);

  let signed: SignedTx | undefined = op[d.slot];
  let reused = false;
  if (signed) {
    const seen = await d.lookup(signed.hash);
    if (seen !== "NOT_FOUND") return { hash: signed.hash, outcome: seen, reusedPersisted: true };
    if (now() <= signed.maxTime) reused = true;
    else signed = undefined; // expired and not on chain: provably can no longer land
  }
  if (!signed) {
    signed = await d.build();
    const persisted: PersistedSigned = { ...signed, signedAt: new Date().toISOString() };
    await d.store.update(d.operationId, (o) => ({ ...o, [d.slot]: persisted }));
  }
  await d.submit(signed.xdr);

  const deadline = Date.now() + (d.timeoutMs ?? 60_000);
  for (;;) {
    const o = await d.lookup(signed.hash);
    if (o !== "NOT_FOUND") return { hash: signed.hash, outcome: o, reusedPersisted: reused };
    if (Date.now() > deadline) return { hash: signed.hash, outcome: "PENDING", reusedPersisted: reused };
    await sleep(d.pollMs ?? 2_000);
  }
}
