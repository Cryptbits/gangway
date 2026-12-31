import { z } from "zod";
import { AssetRefSchema, AmountSchema, PaymentInstructionsSchema, RelayAddressSchema, WalletAddressSchema } from "../schemas/withdrawal";

export const MAIN_PATH = [
  "DRAFT", "ANCHOR_CAPABILITIES_VERIFIED", "AUTHENTICATED", "ANCHOR_WITHDRAWAL_CREATED", "USER_REVIEW_REQUIRED",
  "RELAY_READY", "SMART_WALLET_TRANSFER_SUBMITTED", "RELAY_FUNDED", "ANCHOR_PAYMENT_SUBMITTED",
  "ANCHOR_PAYMENT_CONFIRMED", "ANCHOR_PROCESSING", "SWEEP_REVIEW_REQUIRED", "SWEPT", "COMPLETE",
] as const;
export const EXCEPTIONAL = [
  "UNSUPPORTED", "CANCELLED_BEFORE_FUNDING", "FAILED_BEFORE_FUNDING", "PAYMENT_FAILED", "ANCHOR_REJECTED",
  "ANCHOR_TIMEOUT", "RESCUE_REQUIRED", "RESCUE_SUBMITTED", "RESCUED", "RECOVERY_MATERIAL_MISSING", "MANUAL_REVIEW_REQUIRED",
] as const;
export const STATES = [...MAIN_PATH, ...EXCEPTIONAL] as const;
export type WithdrawalState = (typeof STATES)[number];

export const TERMINAL: ReadonlySet<WithdrawalState> = new Set([
  "COMPLETE", "UNSUPPORTED", "CANCELLED_BEFORE_FUNDING", "FAILED_BEFORE_FUNDING", "RESCUED",
]);

/** States in which value may be sitting in the relay account. */
export const RELAY_EXPOSED: ReadonlySet<WithdrawalState> = new Set([
  "SMART_WALLET_TRANSFER_SUBMITTED", "RELAY_FUNDED", "ANCHOR_PAYMENT_SUBMITTED", "ANCHOR_PAYMENT_CONFIRMED",
  "ANCHOR_PROCESSING", "SWEEP_REVIEW_REQUIRED", "SWEPT", "PAYMENT_FAILED", "ANCHOR_TIMEOUT", "RESCUE_REQUIRED",
  "RESCUE_SUBMITTED", "RECOVERY_MATERIAL_MISSING", "MANUAL_REVIEW_REQUIRED",
]);

const PRE_FUNDING: WithdrawalState[] = [
  "DRAFT", "ANCHOR_CAPABILITIES_VERIFIED", "AUTHENTICATED", "ANCHOR_WITHDRAWAL_CREATED", "USER_REVIEW_REQUIRED", "RELAY_READY",
];

function buildGraph(): Map<WithdrawalState, Set<WithdrawalState>> {
  const g = new Map<WithdrawalState, Set<WithdrawalState>>(STATES.map((s) => [s, new Set()]));
  const add = (from: WithdrawalState, ...to: WithdrawalState[]) => to.forEach((t) => g.get(from)!.add(t));
  // happy path
  for (let i = 0; i < MAIN_PATH.length - 1; i++) add(MAIN_PATH[i]!, MAIN_PATH[i + 1]!);
  // pre-funding exits
  for (const s of PRE_FUNDING) add(s, "UNSUPPORTED", "CANCELLED_BEFORE_FUNDING", "FAILED_BEFORE_FUNDING", "ANCHOR_REJECTED");
  // Interruption case: value reached the relay but the browser never reported it. On-chain evidence unlocks rescue.
  add("USER_REVIEW_REQUIRED", "RESCUE_REQUIRED");
  add("RELAY_READY", "RESCUE_REQUIRED");
  add("DRAFT", "ANCHOR_WITHDRAWAL_CREATED"); // server creates the op after verifying capabilities + auth in one request
  add("ANCHOR_WITHDRAWAL_CREATED", "ANCHOR_REJECTED");
  // funded phase shortcuts
  add("ANCHOR_PAYMENT_CONFIRMED", "SWEEP_REVIEW_REQUIRED", "COMPLETE"); // COMPLETE guarded by anchor status + empty relay
  add("ANCHOR_PROCESSING", "COMPLETE");
  add("SWEEP_REVIEW_REQUIRED", "RESCUE_REQUIRED");
  add("SWEPT", "ANCHOR_PROCESSING");
  // failures once funds may be in the relay
  add("SMART_WALLET_TRANSFER_SUBMITTED", "FAILED_BEFORE_FUNDING", "RESCUE_REQUIRED");
  add("RELAY_FUNDED", "RESCUE_REQUIRED", "ANCHOR_REJECTED");
  add("ANCHOR_PAYMENT_SUBMITTED", "PAYMENT_FAILED", "ANCHOR_TIMEOUT", "RESCUE_REQUIRED");
  add("ANCHOR_PAYMENT_CONFIRMED", "ANCHOR_REJECTED", "ANCHOR_TIMEOUT", "RESCUE_REQUIRED");
  add("ANCHOR_PROCESSING", "ANCHOR_REJECTED", "ANCHOR_TIMEOUT", "RESCUE_REQUIRED");
  add("PAYMENT_FAILED", "RESCUE_REQUIRED", "ANCHOR_PAYMENT_SUBMITTED", "MANUAL_REVIEW_REQUIRED");
  add("ANCHOR_REJECTED", "RESCUE_REQUIRED", "MANUAL_REVIEW_REQUIRED");
  add("ANCHOR_TIMEOUT", "ANCHOR_PROCESSING", "ANCHOR_PAYMENT_CONFIRMED", "COMPLETE", "RESCUE_REQUIRED", "MANUAL_REVIEW_REQUIRED");
  // rescue
  add("RESCUE_REQUIRED", "RESCUE_SUBMITTED", "RECOVERY_MATERIAL_MISSING", "MANUAL_REVIEW_REQUIRED");
  add("RESCUE_SUBMITTED", "RESCUED", "RESCUE_REQUIRED");
  add("RECOVERY_MATERIAL_MISSING", "RESCUE_REQUIRED", "MANUAL_REVIEW_REQUIRED");
  add("MANUAL_REVIEW_REQUIRED", "RESCUE_REQUIRED", "ANCHOR_PROCESSING", "COMPLETE");
  // relay funded states may also be told the relay is ready to rescue from any exposed state
  for (const s of RELAY_EXPOSED) if (!TERMINAL.has(s)) add(s, "MANUAL_REVIEW_REQUIRED");
  return g;
}
export const TRANSITIONS = buildGraph();

export const EvidenceSchema = z.object({
  anchorStatus: z.string().max(64).optional(),
  fundingTxHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  paymentTxHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  sweepTxHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  relayAssetBalance: z.string().optional(),
  anchorStellarTxId: z.string().optional(),
}).strict();
export type Evidence = z.infer<typeof EvidenceSchema>;

export const OperationSnapshotSchema = z.object({
  v: z.literal(1),
  id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
  anchorId: z.string().min(1).max(64),
  wallet: WalletAddressSchema,
  relay: RelayAddressSchema,
  asset: AssetRefSchema,
  requestedAmount: AmountSchema,
  anchorTransactionId: z.string().min(1).max(128),
  state: z.enum(STATES),
  seq: z.number().int().nonnegative(),
  createdAt: z.string(),
  exp: z.number().int(),                      // unix seconds
  instructions: PaymentInstructionsSchema.optional(),
  evidence: EvidenceSchema,
  history: z.array(z.tuple([z.enum(STATES), z.string()])).max(48),
}).strict();
export type OperationSnapshot = z.infer<typeof OperationSnapshotSchema>;
