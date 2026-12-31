import { STATES, type WithdrawalState } from "../../domain/state-machine/withdrawal-state";

export type WdScreen = "starting" | "save_code" | "anchor" | "review" | "paying" | "processing" | "sweep" | "complete" | "rescue" | "missing" | "stopped";

const BY_STATE: Record<WithdrawalState, WdScreen> = {
  DRAFT: "starting", ANCHOR_CAPABILITIES_VERIFIED: "starting", AUTHENTICATED: "starting",
  ANCHOR_WITHDRAWAL_CREATED: "anchor",
  USER_REVIEW_REQUIRED: "review", RELAY_READY: "review",
  SMART_WALLET_TRANSFER_SUBMITTED: "paying", RELAY_FUNDED: "paying", ANCHOR_PAYMENT_SUBMITTED: "paying", PAYMENT_FAILED: "paying",
  ANCHOR_PAYMENT_CONFIRMED: "processing", ANCHOR_PROCESSING: "processing", SWEPT: "processing", ANCHOR_TIMEOUT: "processing",
  SWEEP_REVIEW_REQUIRED: "sweep",
  COMPLETE: "complete",
  RESCUE_REQUIRED: "rescue", RESCUE_SUBMITTED: "rescue",
  RECOVERY_MATERIAL_MISSING: "missing",
  UNSUPPORTED: "stopped", CANCELLED_BEFORE_FUNDING: "stopped", FAILED_BEFORE_FUNDING: "stopped", ANCHOR_REJECTED: "stopped", RESCUED: "stopped", MANUAL_REVIEW_REQUIRED: "stopped",
};

/** Every one of the state machine's states has a screen. (Enforced by a test; a new state cannot silently fall through.) */
export function screenFor(w: { op?: { state: WithdrawalState }; recoveryCode?: string; recoveryAcked: boolean }): WdScreen {
  if (!w.op) return "starting";
  if (w.recoveryCode && !w.recoveryAcked) return "save_code";
  return BY_STATE[w.op.state];
}

export const STEP_LABELS = ["Sign in", "Anchor", "Review", "Payment", "Done"] as const;
export function stepFor(s: WdScreen): number {
  switch (s) { case "starting": case "save_code": return 1; case "anchor": return 2; case "review": return 3; case "paying": case "processing": case "sweep": case "rescue": return 4; case "complete": return 5; default: return 0; }
}
export const ALL_STATES_COVERED = STATES.every((s) => s in BY_STATE);
