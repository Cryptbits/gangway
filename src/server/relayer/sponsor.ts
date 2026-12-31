/** Builds, pays for, signs and submits a sponsored call with a dedicated TESTNET fee-payer account (server-side only). */
import { Account, BASE_FEE, Keypair, Operation, Transaction, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { GangwayError } from "../../domain/errors/errors";
import { TESTNET_PASSPHRASE } from "../../shared/constants";
import type { SponsoredCall } from "./policy";

/** Testnet safety cap per transaction: 5 XLM. */
export const MAX_FEE_STROOPS = 50_000_000n;

export interface SponsorRpc {
  getAccount(id: string): Promise<Account>;
  prepareTransaction(tx: Transaction): Promise<Transaction>;
  sendTransaction(tx: Transaction): Promise<{ status: string; hash: string; errorResult?: { toXdr(f: "base64"): string } }>;
  getTransaction(hash: string): Promise<{ status: string }>;
}
export interface SponsorDeps { rpc: SponsorRpc; feePayer: Keypair; fund: (publicKey: string) => Promise<void>; sleep?: (ms: number) => Promise<void>; pollAttempts?: number }

async function loadFeePayer(d: SponsorDeps): Promise<Account> {
  const id = d.feePayer.publicKey();
  try { return await d.rpc.getAccount(id); }
  catch { /* not created yet, or wiped by a testnet reset: fund it once through Friendbot */ }
  await d.fund(id);
  return d.rpc.getAccount(id);
}

// One sequence number at a time per server process.
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => { const next = queue.then(fn, fn); queue = next.catch(() => undefined); return next; };

export function submitSponsored(call: SponsoredCall, d: SponsorDeps): Promise<{ hash: string }> {
  return serial(async () => {
    const source = await loadFeePayer(d);
    const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: TESTNET_PASSPHRASE })
      .addOperation(Operation.invokeHostFunction({ func: call.func, auth: call.auth }))
      .setTimeout(60)
      .build();
    let prepared: Transaction;
    try { prepared = await d.rpc.prepareTransaction(tx); } // simulates with signature checks enforced
    catch (e) { throw new GangwayError("BAD_REQUEST", `Simulation failed: ${String((e as Error)?.message ?? e).slice(0, 250)}`); }
    if (BigInt(prepared.fee) > MAX_FEE_STROOPS) throw new GangwayError("BAD_REQUEST", "Sponsorship refused: fee is above the testnet cap");
    prepared.sign(d.feePayer);
    const sent = await d.rpc.sendTransaction(prepared);
    if (sent.status !== "PENDING" && sent.status !== "DUPLICATE")
      throw new GangwayError("BAD_REQUEST", `The network did not accept the transaction (${sent.status}${sent.errorResult ? ` ${sent.errorResult.toXdr("base64")}` : ""})`);
    // Hold the queue until the ledger closes so the next request reads a fresh sequence number.
    const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let i = 0; i < (d.pollAttempts ?? 20); i++) {
      try { if ((await d.rpc.getTransaction(sent.hash)).status !== "NOT_FOUND") break; } catch { /* RPC hiccup */ }
      await sleep(1000);
    }
    // The caller confirms the outcome on-chain itself; a hash is never reported as success by this service alone.
    return { hash: sent.hash };
  });
}

export function sdkRpc(url: string): SponsorRpc {
  return new rpc.Server(url) as unknown as SponsorRpc;
}
