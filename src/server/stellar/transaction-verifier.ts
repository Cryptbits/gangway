import type { MemoType } from "../../domain/schemas/withdrawal";

/** Subset of a Horizon transaction record we rely on. */
export interface HorizonTx {
  hash: string;
  successful: boolean;
  source_account: string;
  memo_type: string;
  memo?: string;
  ledger: number;
  created_at: string;
  operation_count: number;
}
/** Subset of a Horizon operation record. */
export interface HorizonOp {
  type: string;
  source_account: string;
  from?: string;
  to?: string;
  asset_type?: string;
  asset_code?: string;
  asset_issuer?: string;
  amount?: string;
}

export interface ExpectedPayment {
  relayAccount: string;
  anchorAccount: string;
  asset: { code: string; issuer: string };
  amount: string; // decimal string, <= 7 dp
  memoType: MemoType;
  memo: string;
}

export type VerifyResult =
  | { ok: true; hash: string; ledger: number }
  | { ok: false; code: string; message: string };

export { toStroopsStrict as toStroops } from "../../domain/amounts";
import { toStroopsStrict as toStroops } from "../../domain/amounts";

const fail = (code: string, message: string): VerifyResult => ({ ok: false, code, message });

/**
 * Independently verify a relay -> anchor classic payment from fetched network data.
 * Exact-match on everything; any deviation fails closed.
 */
export function verifyRelayPayment(
  tx: HorizonTx,
  ops: HorizonOp[],
  expected: ExpectedPayment,
): VerifyResult {
  if (!tx.successful) return fail("TX_NOT_SUCCESSFUL", "transaction did not succeed");
  if (tx.source_account !== expected.relayAccount) return fail("WRONG_SOURCE", "unexpected tx source");
  if (tx.operation_count !== 1 || ops.length !== 1) return fail("UNEXPECTED_OPERATIONS", "must contain exactly one operation");
  const op = ops[0]!;
  if (op.type !== "payment") return fail("WRONG_OPERATION", `operation is ${op.type}`);
  if (op.source_account !== expected.relayAccount || op.from !== expected.relayAccount)
    return fail("WRONG_SOURCE", "payment not from relay");
  if (op.to !== expected.anchorAccount) return fail("WRONG_DESTINATION", "payment destination mismatch");
  if (op.asset_type === "native" || op.asset_code !== expected.asset.code || op.asset_issuer !== expected.asset.issuer)
    return fail("WRONG_ASSET", "payment asset mismatch");
  if (!op.amount || toStroops(op.amount) !== toStroops(expected.amount))
    return fail("WRONG_AMOUNT", "payment amount mismatch");
  if (tx.memo_type !== expected.memoType) return fail("WRONG_MEMO_TYPE", "memo type mismatch");
  if (tx.memo !== expected.memo) return fail("WRONG_MEMO", "memo mismatch");
  return { ok: true, hash: tx.hash, ledger: tx.ledger };
}

// ---------------------------------------------------------------------------------------------------------------------
// Sweep verification (Soroban SAC transfer relay -> smart wallet)
// ---------------------------------------------------------------------------------------------------------------------
export interface HorizonAssetBalanceChange {
  type: string; from?: string; to?: string; amount: string;
  asset_type: string; asset_code?: string; asset_issuer?: string;
}
export interface HorizonInvokeOp extends HorizonOp {
  function?: string;
  asset_balance_changes?: HorizonAssetBalanceChange[];
}
export interface ExpectedSweep {
  relayAccount: string; walletContract: string;
  asset: { code: string; issuer: string };
  /** Upper bound: never accept more than the balance the user approved to sweep. */
  maxAmount: string;
}

export function verifySweep(tx: HorizonTx, ops: HorizonInvokeOp[], expected: ExpectedSweep): VerifyResult & { amount?: string } {
  if (!tx.successful) return fail("TX_NOT_SUCCESSFUL", "transaction did not succeed");
  if (tx.source_account !== expected.relayAccount) return fail("WRONG_SOURCE", "sweep not sourced by relay");
  if (tx.operation_count !== 1 || ops.length !== 1) return fail("UNEXPECTED_OPERATIONS", "sweep must contain exactly one operation");
  if (tx.memo_type !== "none") return fail("WRONG_MEMO", "sweep must not carry a memo");
  const op = ops[0]!;
  if (op.type !== "invoke_host_function") return fail("WRONG_OPERATION", `operation is ${op.type}`);
  const changes = op.asset_balance_changes ?? [];
  if (changes.length !== 1) return fail("UNEXPECTED_BALANCE_CHANGES", "sweep must move exactly one asset balance");
  const c = changes[0]!;
  if (c.type !== "transfer" || c.from !== expected.relayAccount || c.to !== expected.walletContract)
    return fail("WRONG_DESTINATION", "sweep did not transfer relay -> wallet");
  if (c.asset_code !== expected.asset.code || c.asset_issuer !== expected.asset.issuer) return fail("WRONG_ASSET", "sweep asset mismatch");
  if (toStroops(c.amount) > toStroops(expected.maxAmount)) return fail("WRONG_AMOUNT", "sweep exceeds approved balance");
  return { ok: true, hash: tx.hash, ledger: tx.ledger, amount: c.amount };
}
