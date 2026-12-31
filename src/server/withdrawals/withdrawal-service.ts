import { randomBytes } from "node:crypto";
import { z } from "zod";
import { StrKey } from "@stellar/stellar-sdk";
import { GangwayError } from "../../domain/errors/errors";
import { AmountSchema } from "../../domain/schemas/withdrawal";
import { toStroopsStrict } from "../../domain/amounts";
import { applyTransition } from "../../domain/state-machine/transition-guards";
import { RELAY_EXPOSED, type Evidence, type OperationSnapshot, type WithdrawalState } from "../../domain/state-machine/withdrawal-state";
import { diagnoseRelay } from "../../domain/recovery/recovery-policy";
import { requireWithdrawalCapabilities } from "../anchors/capability-discovery";
import { readJwtClaims } from "../protocols/auth";
import { ANCHOR_FAILURE_STATUSES, extractPaymentInstructions, fetchTransaction, initiateWithdrawal } from "../protocols/sep24";
import { verifyRelayPayment, verifySweep } from "../stellar/transaction-verifier";
import { anchorContext, type Deps } from "./context";
import { signOperation, verifyOperation } from "./operation-token";

const PROCESSING_STATUSES = ["pending_user_transfer_complete", "pending_anchor", "pending_external", "pending_stellar", "pending_trust", "pending_user", "on_hold"];
export const MIN_RELAY_XLM = "2.5000000"; // 1 base + trustline reserve (1.5) + fee headroom

export const CreateWithdrawalSchema = z.object({
  anchorId: z.string().min(1).max(64),
  walletAddress: z.string().refine((s) => StrKey.isValidContract(s), "wallet must be a C address"),
  relayAddress: z.string().refine((s) => StrKey.isValidEd25519PublicKey(s), "relay must be a G address"),
  assetCode: z.string().regex(/^[A-Za-z0-9]{1,12}$/),
  amount: AmountSchema,
  authMethod: z.literal("sep45").default("sep45"),
}).strict();
export type CreateWithdrawalInput = z.infer<typeof CreateWithdrawalSchema>;

export interface OperationView {
  operationId: string;
  operationToken: string;
  state: WithdrawalState;
  anchorStatus?: string;
  instructions?: OperationSnapshot["instructions"];
  evidence: Evidence;
  history: OperationSnapshot["history"];
  relayExposed: boolean;
  message: string;
}

const MESSAGES: Partial<Record<WithdrawalState, string>> = {
  ANCHOR_WITHDRAWAL_CREATED: "Complete the anchor's steps in its window. Gangway is waiting for payment instructions.",
  USER_REVIEW_REQUIRED: "Review the exact destination, amount and memo before anything moves.",
  RELAY_READY: "The temporary relay account is ready.",
  RELAY_FUNDED: "The relay holds the amount to pay. Nothing has been sent to the anchor yet.",
  ANCHOR_PAYMENT_SUBMITTED: "Payment submitted. Waiting for network confirmation.",
  ANCHOR_PAYMENT_CONFIRMED: "Payment confirmed on-chain. The anchor has not completed the withdrawal yet.",
  ANCHOR_PROCESSING: "The anchor is processing your withdrawal.",
  SWEEP_REVIEW_REQUIRED: "Funds remain in the relay. Review a sweep back to your wallet.",
  COMPLETE: "The anchor reports this withdrawal as completed.",
  ANCHOR_REJECTED: "The anchor ended this withdrawal without completing it.",
  RESCUE_REQUIRED: "Funds may be in the relay. Use recovery to return them to your wallet.",
  RECOVERY_MATERIAL_MISSING: "Recovery material is missing. Gangway's server cannot recover relay keys.",
};

function view(op: OperationSnapshot, secret: string): OperationView {
  return {
    operationId: op.id, operationToken: signOperation(op, secret), state: op.state, anchorStatus: op.evidence.anchorStatus,
    instructions: op.instructions, evidence: op.evidence, history: op.history, relayExposed: RELAY_EXPOSED.has(op.state),
    message: MESSAGES[op.state] ?? op.state.replaceAll("_", " ").toLowerCase(),
  };
}

function loadOp(deps: Deps, token: string, operationId: string): OperationSnapshot {
  const op = verifyOperation(token, deps.env.OPERATION_TOKEN_SECRET, Math.floor(deps.now().getTime() / 1000));
  if (op.id !== operationId) throw new GangwayError("OPERATION_MISMATCH", "Operation token does not belong to this operation");
  return op;
}

// ------------------------------------------------------------------------------------------------ create
export async function createWithdrawal(deps: Deps, input: CreateWithdrawalInput, jwt: string): Promise<OperationView & { interactiveUrl: string; accountParamOmitted: boolean }> {
  const { anchor, http, capabilities } = await anchorContext(deps, input.anchorId);
  const asset = anchor.assets.find((a) => a.code === input.assetCode);
  if (!asset) throw new GangwayError("ASSET_NOT_ALLOWED", "Asset is not configured for this anchor");
  if (toStroopsStrict(input.amount) > toStroopsStrict(deps.env.MAX_WITHDRAWAL_AMOUNT)) throw new GangwayError("AMOUNT_OUT_OF_BOUNDS", "Amount exceeds the testnet limit");
  if (input.relayAddress === input.walletAddress) throw new GangwayError("BAD_REQUEST", "Relay and wallet must differ");

  requireWithdrawalCapabilities(capabilities, asset, input.authMethod);
  const cap = capabilities.assets.find((a) => a.code === asset.code)!;
  const n = Number(input.amount);
  if (cap.limits?.min !== undefined && n < cap.limits.min) throw new GangwayError("AMOUNT_OUT_OF_BOUNDS", "Amount below the anchor's minimum");
  if (cap.limits?.max !== undefined && n > cap.limits.max) throw new GangwayError("AMOUNT_OUT_OF_BOUNDS", "Amount above the anchor's maximum");

  const claims = readJwtClaims(jwt);
  if (!claims.sub || claims.sub.split(":")[0] !== input.walletAddress) throw new GangwayError("UNAUTHENTICATED", "The anchor token was not issued for this wallet");
  if (claims.exp !== undefined && claims.exp * 1000 <= deps.now().getTime()) throw new GangwayError("UNAUTHENTICATED", "The anchor token has expired");

  const { anchorTransactionId, interactiveUrl, accountParamOmitted } = await initiateWithdrawal(http, capabilities.sep24.transferServer!, jwt, {
    asset, amount: input.amount, relayAccount: input.relayAddress, allowedInteractiveOrigins: anchor.allowedOrigins,
  });

  const now = deps.now();
  let op: OperationSnapshot = {
    v: 1, id: randomBytes(18).toString("base64url"), anchorId: anchor.id, wallet: input.walletAddress, relay: input.relayAddress,
    asset, requestedAmount: input.amount, anchorTransactionId, state: "DRAFT", seq: 0, createdAt: now.toISOString(),
    exp: Math.floor(now.getTime() / 1000) + deps.env.OPERATION_TTL_SECONDS, evidence: { anchorStatus: "incomplete" }, history: [["DRAFT", now.toISOString()]],
  };
  for (const to of ["ANCHOR_CAPABILITIES_VERIFIED", "AUTHENTICATED", "ANCHOR_WITHDRAWAL_CREATED"] as const) op = applyTransition(op, { to, now });
  return { ...view(op, deps.env.OPERATION_TOKEN_SECRET), interactiveUrl, accountParamOmitted };
}

// ------------------------------------------------------------------------------------------------ refresh
export async function refreshWithdrawal(deps: Deps, operationId: string, token: string, jwt: string): Promise<OperationView> {
  let op = loadOp(deps, token, operationId);
  const { http, capabilities } = await anchorContext(deps, op.anchorId);
  const tx = await fetchTransaction(http, capabilities.sep24.transferServer!, jwt, op.anchorTransactionId);
  const now = deps.now();
  const status = tx.status;
  op = { ...op, evidence: { ...op.evidence, anchorStatus: status } };

  const preFunding: WithdrawalState[] = ["ANCHOR_WITHDRAWAL_CREATED", "USER_REVIEW_REQUIRED", "RELAY_READY"];
  const cap = capabilities.assets.find((a) => a.code === op.asset.code);

  if (status === "pending_user_transfer_start" && preFunding.includes(op.state)) {
    const instructions = extractPaymentInstructions(tx, {
      anchorTransactionId: op.anchorTransactionId, asset: op.asset, requestedAmount: op.requestedAmount, relay: op.relay, wallet: op.wallet,
      maxAmount: deps.env.MAX_WITHDRAWAL_AMOUNT, anchorLimits: cap?.limits, now,
    });
    if (op.instructions) {
      const o = op.instructions;
      if (o.anchorAccount !== instructions.anchorAccount || o.memo !== instructions.memo || o.memoType !== instructions.memoType || o.amount !== instructions.amount)
        throw new GangwayError("INSTRUCTIONS_INVALID", "The anchor changed its payment instructions after review began; refusing to continue");
    } else {
      op = { ...op, instructions };
      op = applyTransition(op, { to: "USER_REVIEW_REQUIRED", now });
    }
  } else if (ANCHOR_FAILURE_STATUSES.has(status) && !["COMPLETE", "ANCHOR_REJECTED"].includes(op.state)) {
    if (!(op.state === "RESCUE_REQUIRED" || op.state === "RESCUE_SUBMITTED" || op.state === "RECOVERY_MATERIAL_MISSING" || op.state === "MANUAL_REVIEW_REQUIRED"))
      op = applyTransition(op, { to: "ANCHOR_REJECTED", now });
  } else if (["ANCHOR_PAYMENT_CONFIRMED", "ANCHOR_TIMEOUT", "ANCHOR_PROCESSING", "SWEPT"].includes(op.state)) {
    if (status === "completed") {
      const facts = await deps.horizon.inspectAccount(op.relay, op.asset);
      op = { ...op, evidence: { ...op.evidence, relayAssetBalance: facts.assetBalance } };
      op = applyTransition(op, { to: "COMPLETE", now }); // guard: anchor completed + payment verified + relay empty
    } else if (op.state !== "ANCHOR_PROCESSING" && PROCESSING_STATUSES.includes(status)) {
      op = applyTransition(op, { to: "ANCHOR_PROCESSING", now });
    }
  }
  return view(op, deps.env.OPERATION_TOKEN_SECRET);
}

// ------------------------------------------------------------------------------------------------ relay
export const RelayPhaseSchema = z.object({
  phase: z.enum(["ready", "funded", "inspect"]),
  fundingTxHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();

export async function verifyRelay(deps: Deps, operationId: string, token: string, input: z.infer<typeof RelayPhaseSchema>) {
  let op = loadOp(deps, token, operationId);
  const now = deps.now();
  const facts = await deps.horizon.inspectAccount(op.relay, op.asset);
  const diagnosis = diagnoseRelay({
    relayExists: facts.exists, hasTrustline: facts.hasTrustline, relayAssetBalance: facts.assetBalance, state: op.state,
    paymentConfirmed: !!op.evidence.paymentTxHash, vault: "unlocked",
  });

  if (input.phase === "ready" && op.state === "USER_REVIEW_REQUIRED") {
    if (!facts.exists || !facts.hasTrustline) throw new GangwayError("RELAY_NOT_READY", "Relay account or trustline does not exist on-chain yet");
    if (toStroopsStrict(facts.nativeBalance) < toStroopsStrict(MIN_RELAY_XLM)) throw new GangwayError("RELAY_NOT_READY", "Relay lacks the native reserve for fees");
    op = applyTransition(op, { to: "RELAY_READY", now });
  }
  if (input.phase === "funded" && op.instructions && (op.state === "RELAY_READY" || op.state === "SMART_WALLET_TRANSFER_SUBMITTED")) {
    if (input.fundingTxHash) {
      const { tx } = await deps.horizon.getTransaction(input.fundingTxHash);
      if (!tx.successful) throw new GangwayError("TX_VERIFICATION_FAILED", "Funding transaction did not succeed");
      op = { ...op, evidence: { ...op.evidence, fundingTxHash: input.fundingTxHash } };
    }
    if (op.state === "RELAY_READY") op = applyTransition(op, { to: "SMART_WALLET_TRANSFER_SUBMITTED", now });
    op = applyTransition(op, { to: "RELAY_FUNDED", now, evidence: { relayAssetBalance: facts.assetBalance } });
  }
  return { ...view(op, deps.env.OPERATION_TOKEN_SECRET), relay: { address: op.relay, ...facts }, diagnosis };
}

// ------------------------------------------------------------------------------------------------ payment
export const PaymentEvidenceSchema = z.object({ txHash: z.string().regex(/^[a-f0-9]{64}$/, "64 lowercase hex characters") }).strict();

export async function verifyPayment(deps: Deps, operationId: string, token: string, txHash: string) {
  let op = loadOp(deps, token, operationId);
  const now = deps.now();
  if (!op.instructions) throw new GangwayError("INSTRUCTIONS_NOT_READY", "No validated payment instructions for this operation");
  if (op.state === "ANCHOR_PAYMENT_CONFIRMED" && op.evidence.paymentTxHash === txHash) return { verified: true as const, ...view(op, deps.env.OPERATION_TOKEN_SECRET) };

  const { tx, ops } = await deps.horizon.getTransaction(txHash);
  const ins = op.instructions;
  const result = verifyRelayPayment(tx, ops, {
    relayAccount: op.relay, anchorAccount: ins.anchorAccount, asset: ins.asset, amount: ins.amount, memoType: ins.memoType, memo: ins.memo,
  });
  if (!result.ok) {
    if (result.code === "TX_NOT_SUCCESSFUL" && (op.state === "RELAY_FUNDED" || op.state === "ANCHOR_PAYMENT_SUBMITTED")) {
      if (op.state === "RELAY_FUNDED") op = applyTransition(op, { to: "ANCHOR_PAYMENT_SUBMITTED", now });
      op = applyTransition(op, { to: "PAYMENT_FAILED", now });
    }
    return { verified: false as const, reason: result.code, detail: result.message, ...view(op, deps.env.OPERATION_TOKEN_SECRET) };
  }
  const created = new Date(tx.created_at).getTime();
  if (created < new Date(op.createdAt).getTime() - 60_000) throw new GangwayError("TX_VERIFICATION_FAILED", "Transaction predates this operation");
  if (ins.deadline && created > new Date(ins.deadline).getTime() + 60_000) throw new GangwayError("TX_VERIFICATION_FAILED", "Transaction was submitted after the anchor's deadline");

  if (op.state === "RELAY_FUNDED") op = applyTransition(op, { to: "ANCHOR_PAYMENT_SUBMITTED", now });
  if (op.state !== "ANCHOR_PAYMENT_SUBMITTED" && op.state !== "PAYMENT_FAILED" && op.state !== "ANCHOR_TIMEOUT")
    throw new GangwayError("ILLEGAL_TRANSITION", `Cannot confirm a payment from state ${op.state}`);
  if (op.state === "PAYMENT_FAILED") op = applyTransition(op, { to: "ANCHOR_PAYMENT_SUBMITTED", now });
  if (op.state === "ANCHOR_PAYMENT_SUBMITTED" || op.state === "ANCHOR_TIMEOUT")
    op = applyTransition(op, { to: "ANCHOR_PAYMENT_CONFIRMED", now, evidence: { paymentTxHash: txHash } });
  const facts = await deps.horizon.inspectAccount(op.relay, op.asset);
  op = { ...op, evidence: { ...op.evidence, relayAssetBalance: facts.assetBalance } };
  if (toStroopsStrict(facts.assetBalance) > 0n) op = applyTransition(op, { to: "SWEEP_REVIEW_REQUIRED", now });
  return { verified: true as const, ...view(op, deps.env.OPERATION_TOKEN_SECRET) };
}

// ------------------------------------------------------------------------------------------------ sweep / rescue
export async function verifySweepEvidence(deps: Deps, operationId: string, token: string, txHash: string) {
  let op = loadOp(deps, token, operationId);
  const now = deps.now();
  const rescue = op.state === "RESCUE_REQUIRED" || op.state === "RESCUE_SUBMITTED";
  if (!rescue && op.state !== "SWEEP_REVIEW_REQUIRED") throw new GangwayError("ILLEGAL_TRANSITION", `A sweep cannot be confirmed from state ${op.state}`);
  const approved = op.evidence.relayAssetBalance ?? op.instructions?.amount ?? "0";
  const { tx, ops } = await deps.horizon.getTransaction(txHash);
  const v = verifySweep(tx, ops, { relayAccount: op.relay, walletContract: op.wallet, asset: op.asset, maxAmount: approved });
  if (!v.ok) return { verified: false as const, reason: v.code, detail: v.message, ...view(op, deps.env.OPERATION_TOKEN_SECRET) };

  const facts = await deps.horizon.inspectAccount(op.relay, op.asset);
  const evidence = { sweepTxHash: txHash, relayAssetBalance: facts.assetBalance };
  if (rescue) {
    if (op.state === "RESCUE_REQUIRED") op = applyTransition(op, { to: "RESCUE_SUBMITTED", now });
    op = toStroopsStrict(facts.assetBalance) === 0n ? applyTransition(op, { to: "RESCUED", now, evidence }) : applyTransition(op, { to: "RESCUE_REQUIRED", now, evidence });
  } else {
    op = applyTransition(op, { to: "SWEPT", now, evidence });
  }
  return { verified: true as const, ...view(op, deps.env.OPERATION_TOKEN_SECRET) };
}

// ------------------------------------------------------------------------------------------------ events
export const EventSchema = z.object({ event: z.enum(["CANCEL", "RESCUE_START", "RECOVERY_MISSING", "SWEEP_REVIEW"]) }).strict();

export async function applyEvent(deps: Deps, operationId: string, token: string, event: z.infer<typeof EventSchema>["event"]) {
  let op = loadOp(deps, token, operationId);
  const now = deps.now();
  const facts = ["RESCUE_START", "SWEEP_REVIEW", "RECOVERY_MISSING"].includes(event) ? await deps.horizon.inspectAccount(op.relay, op.asset) : undefined;
  const evidence = facts ? { relayAssetBalance: facts.assetBalance } : undefined;
  const funded = facts ? toStroopsStrict(facts.assetBalance) > 0n : false;
  switch (event) {
    case "CANCEL": op = applyTransition(op, { to: "CANCELLED_BEFORE_FUNDING", now }); break;
    case "RESCUE_START":
      if (!funded) throw new GangwayError("RELAY_NOT_READY", "The relay holds no funds; nothing to rescue");
      op = applyTransition(op, { to: "RESCUE_REQUIRED", now, evidence }); break;
    case "RECOVERY_MISSING":
      if (op.state !== "RESCUE_REQUIRED") op = applyTransition(op, { to: "RESCUE_REQUIRED", now, evidence });
      op = applyTransition(op, { to: "RECOVERY_MATERIAL_MISSING", now }); break;
    case "SWEEP_REVIEW":
      op = applyTransition(op, { to: "SWEEP_REVIEW_REQUIRED", now, evidence }); break;
  }
  return view(op, deps.env.OPERATION_TOKEN_SECRET);
}
