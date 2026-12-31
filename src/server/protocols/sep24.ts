import { z } from "zod";
import { StrKey } from "@stellar/stellar-sdk";
import { GangwayError } from "../../domain/errors/errors";
import { AmountSchema, PaymentInstructionsSchema, validateMemo, type PaymentInstructions } from "../../domain/schemas/withdrawal";
import { toStroopsStrict } from "../../domain/amounts";
import type { AssetRef } from "../config/anchors";
import { safeAnchorError, type AnchorHttp, type HttpResult } from "../anchors/anchor-client";

export const InteractiveResponseSchema = z.object({
  type: z.literal("interactive_customer_info_needed"),
  url: z.string().max(2048),
  id: z.string().min(1).max(128),
}).loose();

/** SEP-24 transaction statuses (spec "Transaction object"). Unknown values are preserved but treated as in-progress. */
export const KNOWN_STATUSES = [
  "incomplete", "pending_user_transfer_start", "pending_user_transfer_complete", "pending_external", "pending_anchor",
  "on_hold", "pending_stellar", "pending_trust", "pending_user", "completed", "refunded", "expired", "no_market",
  "too_small", "too_large", "error",
] as const;
export const ANCHOR_FAILURE_STATUSES: ReadonlySet<string> = new Set(["refunded", "expired", "no_market", "too_small", "too_large", "error"]);

const optStr = z.string().nullish();
export const Sep24TransactionSchema = z.object({
  id: z.string().min(1).max(128),
  kind: z.string(),
  status: z.string().max(64),
  amount_in: optStr,
  amount_in_asset: optStr,
  amount_out: optStr,
  withdraw_anchor_account: optStr,
  withdraw_memo: optStr,
  withdraw_memo_type: optStr,
  user_action_required_by: optStr,
  stellar_transaction_id: optStr,
  more_info_url: optStr,
  message: optStr,
}).loose();
export type Sep24Transaction = z.infer<typeof Sep24TransactionSchema>;

export function validateInteractiveUrl(raw: string, allowedOrigins: readonly string[]): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new GangwayError("ANCHOR_BAD_RESPONSE", "Anchor returned an invalid interactive URL"); }
  if (u.protocol !== "https:" || !allowedOrigins.includes(u.origin) || u.username || u.password)
    throw new GangwayError("ANCHOR_BAD_RESPONSE", "Interactive URL is outside the anchor's allowlisted origins");
  return u.toString();
}

function failIfError(r: HttpResult): void {
  if (r.status === 403) throw new GangwayError("UNAUTHENTICATED", "The anchor did not accept the authentication token");
  if (r.status >= 400) throw new GangwayError("ANCHOR_REJECTED", safeAnchorError(r.json), { anchorStatus: r.status });
}

export async function initiateWithdrawal(
  http: AnchorHttp, transferServer: string, jwt: string,
  p: { asset: AssetRef; amount: string; relayAccount: string; allowedInteractiveOrigins: readonly string[] },
): Promise<{ anchorTransactionId: string; interactiveUrl: string; accountParamOmitted: boolean }> {
  const send = (withAccount: boolean) => http.postForm(`${transferServer}/transactions/withdraw/interactive`, {
    asset_code: p.asset.code,
    asset_issuer: p.asset.issuer,
    amount: p.amount,
    // SEP-24: "the classic account ... the client will use as the source of the withdrawal payment".
    ...(withAccount ? { account: p.relayAccount } : {}),
    lang: "en",
  }, jwt);
  let r = await send(true);
  let accountParamOmitted = false;
  // Compatibility fallback (used at most once, always reported): some anchors insist `account` equals the token's account.
  // Gangway never depends on the anchor knowing the relay: it verifies the payment's source on-chain itself and the anchor
  // matches withdrawals by memo, so retrying without `account` is safe. Only taken when the anchor's own message names the account.
  if ((r.status === 400 || r.status === 422) && /account/i.test(safeAnchorError(r.json))) { r = await send(false); accountParamOmitted = true; }
  failIfError(r);
  const parsed = InteractiveResponseSchema.safeParse(r.json);
  if (!parsed.success) throw new GangwayError("ANCHOR_BAD_RESPONSE", "Anchor returned an unexpected withdrawal response");
  return { anchorTransactionId: parsed.data.id, interactiveUrl: validateInteractiveUrl(parsed.data.url, p.allowedInteractiveOrigins), accountParamOmitted };
}

export async function fetchTransaction(http: AnchorHttp, transferServer: string, jwt: string, id: string): Promise<Sep24Transaction> {
  const r = await http.get(`${transferServer}/transaction?id=${encodeURIComponent(id)}`, jwt);
  failIfError(r);
  const parsed = z.object({ transaction: Sep24TransactionSchema }).safeParse(r.json);
  if (!parsed.success) throw new GangwayError("ANCHOR_BAD_RESPONSE", "Anchor returned an unexpected transaction response");
  if (parsed.data.transaction.id !== id) throw new GangwayError("ANCHOR_BAD_RESPONSE", "Anchor returned a different transaction");
  return parsed.data.transaction;
}

export interface InstructionContext {
  anchorTransactionId: string;
  asset: AssetRef;
  requestedAmount: string;
  relay: string;
  wallet: string;
  maxAmount: string;
  anchorLimits?: { min?: number; max?: number };
  now?: Date;
}

/**
 * Turns an anchor transaction (status pending_user_transfer_start) into validated payment instructions.
 * Everything the anchor says is untrusted until it passes here.
 */
export function extractPaymentInstructions(tx: Sep24Transaction, ctx: InstructionContext): PaymentInstructions {
  const bad = (m: string) => new GangwayError("INSTRUCTIONS_INVALID", m);
  if (tx.id !== ctx.anchorTransactionId) throw bad("Transaction id mismatch");
  if (tx.kind !== "withdrawal") throw bad("Anchor transaction is not a withdrawal");
  if (tx.status !== "pending_user_transfer_start")
    throw new GangwayError("INSTRUCTIONS_NOT_READY", `Anchor status is ${tx.status}; payment instructions are not available yet`);

  const amount = AmountSchema.safeParse(tx.amount_in);
  if (!amount.success) throw bad("Anchor did not provide a valid amount_in");
  const stroops = toStroopsStrict(amount.data);
  if (stroops > toStroopsStrict(ctx.maxAmount)) throw new GangwayError("AMOUNT_OUT_OF_BOUNDS", "Anchor amount exceeds Gangway's testnet limit");
  const n = Number(amount.data);
  if (ctx.anchorLimits?.min !== undefined && n < ctx.anchorLimits.min) throw new GangwayError("AMOUNT_OUT_OF_BOUNDS", "Amount below anchor minimum");
  if (ctx.anchorLimits?.max !== undefined && n > ctx.anchorLimits.max) throw new GangwayError("AMOUNT_OUT_OF_BOUNDS", "Amount above anchor maximum");

  const dest = tx.withdraw_anchor_account;
  if (!dest || !StrKey.isValidEd25519PublicKey(dest)) throw bad("Anchor destination is not a valid classic (G) account");
  if (dest === ctx.relay || dest === ctx.wallet) throw bad("Anchor destination equals one of the user's own accounts");

  const memoType = tx.withdraw_memo_type;
  const memo = tx.withdraw_memo;
  if (memoType !== "text" && memoType !== "id" && memoType !== "hash") throw bad("Anchor memo type is missing or unsupported");
  if (!memo) throw bad("Anchor did not provide a memo");
  const memoErr = validateMemo(memoType, memo);
  if (memoErr) throw bad(`Anchor memo invalid: ${memoErr}`);

  if (tx.amount_in_asset) {
    const expected = `stellar:${ctx.asset.code}:${ctx.asset.issuer}`;
    if (tx.amount_in_asset !== expected) throw bad("Anchor expects a different asset than the one requested");
  }

  const now = ctx.now ?? new Date();
  let deadline: string | undefined;
  if (tx.user_action_required_by) {
    const d = new Date(tx.user_action_required_by);
    if (Number.isNaN(d.getTime())) throw bad("Anchor deadline is not a valid timestamp");
    if (d.getTime() <= now.getTime()) throw new GangwayError("INSTRUCTIONS_INVALID", "Anchor's payment deadline has already passed");
    deadline = d.toISOString();
  }

  let moreInfoUrl: string | undefined;
  if (tx.more_info_url) { try { const u = new URL(tx.more_info_url); if (u.protocol === "https:") moreInfoUrl = u.toString(); } catch { /* ignore */ } }

  return PaymentInstructionsSchema.parse({
    anchorTransactionId: tx.id, anchorAccount: dest, amount: amount.data, memoType, memo, asset: ctx.asset,
    deadline, moreInfoUrl,
    amountDiffersFromRequest: stroops !== toStroopsStrict(ctx.requestedAmount),
    validatedAt: now.toISOString(),
  });
}
