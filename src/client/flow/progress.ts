import { STATES, type Evidence, type WithdrawalState } from "../../domain/state-machine/withdrawal-state";

export type StepStatus = "done" | "active" | "failed" | "pending";
export interface ProgressStep { id: StepId; title: string; detail: string; status: StepStatus; txHash?: string }
export type StepId = "signin" | "anchor" | "review" | "fund" | "pay" | "payout";

const TITLES: Record<StepId, string> = {
  signin: "Sign in with your passkey", anchor: "Anchor instructions", review: "Review and approve",
  fund: "Move funds to the relay", pay: "Pay the anchor", payout: "Anchor payout",
};
const ORDER: StepId[] = ["signin", "anchor", "review", "fund", "pay", "payout"];

/** Where each state sits: the index of the step in progress, and whether that step is stuck rather than moving. */
type Pos = { at: number; failed?: boolean; allDone?: boolean };
/** Stopped states stop *somewhere*; the evidence says where. */
const stoppedAt = (e: Evidence, hasInstructions: boolean): number => (e.paymentTxHash ? 5 : e.fundingTxHash ? 4 : hasInstructions ? 2 : 1);

function position(state: WithdrawalState, e: Evidence, hasInstructions: boolean): Pos {
  switch (state) {
    case "DRAFT": case "ANCHOR_CAPABILITIES_VERIFIED": case "AUTHENTICATED": return { at: 0 };
    case "ANCHOR_WITHDRAWAL_CREATED": return { at: 1 };
    case "USER_REVIEW_REQUIRED": return { at: 2 };
    case "RELAY_READY": case "SMART_WALLET_TRANSFER_SUBMITTED": return { at: 3 };
    case "RELAY_FUNDED": case "ANCHOR_PAYMENT_SUBMITTED": return { at: 4 };
    case "PAYMENT_FAILED": return { at: 4, failed: true };
    case "ANCHOR_PAYMENT_CONFIRMED": case "ANCHOR_PROCESSING": case "SWEPT": case "ANCHOR_TIMEOUT": case "SWEEP_REVIEW_REQUIRED": return { at: 5 };
    case "COMPLETE": return { at: 5, allDone: true };
    case "RESCUE_REQUIRED": case "RESCUE_SUBMITTED": return { at: stoppedAt(e, hasInstructions) };
    case "ANCHOR_REJECTED": case "RECOVERY_MATERIAL_MISSING": case "MANUAL_REVIEW_REQUIRED": case "CANCELLED_BEFORE_FUNDING":
    case "FAILED_BEFORE_FUNDING": case "UNSUPPORTED": case "RESCUED":
      return { at: stoppedAt(e, hasInstructions), failed: true };
  }
}

const ACTIVE_DETAIL: Record<StepId, string> = {
  signin: "Approve with your passkey to start.", anchor: "Finish the form in the anchor's window.", review: "Check the exact destination, amount and memo.",
  fund: "Your wallet is sending the amount to the relay.", pay: "The relay is paying the anchor with its memo.", payout: "The anchor is processing your withdrawal.",
};
const DONE_DETAIL: Record<StepId, string> = {
  signin: "Signed in to the anchor.", anchor: "Payment instructions received and checked.", review: "You approved the exact payment.",
  fund: "Relay funded, confirmed on-chain.", pay: "Payment confirmed on-chain.", payout: "The anchor reports the withdrawal as completed.",
};

/** The six-step journey for a withdrawal, derived only from recorded state and evidence. Never invents progress. */
export function progressFor(op: { state: WithdrawalState; evidence: Evidence; instructions?: unknown }): ProgressStep[] {
  const pos = position(op.state, op.evidence, !!op.instructions);
  return ORDER.map((id, i): ProgressStep => {
    const base = { id, title: TITLES[id] };
    const txHash = id === "fund" ? op.evidence.fundingTxHash : id === "pay" ? op.evidence.paymentTxHash : undefined;
    const withHash = txHash ? { txHash } : {};
    if (pos.allDone || i < pos.at) return { ...base, status: "done", detail: DONE_DETAIL[id], ...withHash };
    if (i === pos.at) {
      if (pos.failed) return { ...base, status: "failed", detail: failedDetail(op.state), ...withHash };
      return { ...base, status: "active", detail: op.state === "ANCHOR_TIMEOUT" ? "The anchor is slower than expected. Keep checking." : ACTIVE_DETAIL[id], ...withHash };
    }
    return { ...base, status: "pending", detail: "", ...withHash };
  });
}

function failedDetail(state: WithdrawalState): string {
  switch (state) {
    case "PAYMENT_FAILED": return "The payment didn't go through. You can retry or return the funds.";
    case "CANCELLED_BEFORE_FUNDING": return "Cancelled. No funds moved.";
    case "FAILED_BEFORE_FUNDING": return "Stopped before any funds moved.";
    case "UNSUPPORTED": return "This anchor can't do this withdrawal.";
    case "ANCHOR_REJECTED": return "The anchor ended this withdrawal.";
    case "RESCUED": return "Stopped. Funds were returned to your wallet.";
    case "RECOVERY_MATERIAL_MISSING": return "The relay key is missing on this device.";
    default: return "Needs your attention.";
  }
}

/** Whether the leftover-funds return belongs in the picture for this state. */
export const showsReturn = (state: WithdrawalState, e: Evidence): boolean =>
  !!e.sweepTxHash || ["SWEEP_REVIEW_REQUIRED", "SWEPT", "RESCUE_REQUIRED", "RESCUE_SUBMITTED", "RESCUED"].includes(state);

/** Exported so a test can assert full coverage of the state machine. */
export const ALL_STATES_HAVE_PROGRESS = STATES.every((s) => progressFor({ state: s, evidence: {} }).length === ORDER.length);
