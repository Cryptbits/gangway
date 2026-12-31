import { GangwayError } from "../errors/errors";
import { toStroopsStrict } from "../amounts";
import { RELAY_EXPOSED, TRANSITIONS, TERMINAL, type Evidence, type OperationSnapshot, type WithdrawalState } from "./withdrawal-state";

export interface TransitionInput {
  to: WithdrawalState;
  /** Evidence gathered by the caller from *verified* sources (anchor response, chain data). */
  evidence?: Partial<Evidence>;
  now?: Date;
}
export type GuardResult = { ok: true } | { ok: false; reason: string };
const no = (reason: string): GuardResult => ({ ok: false, reason });

/** Central guard. Every state change in the system goes through here. */
export function checkTransition(op: OperationSnapshot, input: TransitionInput): GuardResult {
  const { to } = input;
  if (TERMINAL.has(op.state)) return no(`${op.state} is terminal`);
  if (op.state === to) return no("already in that state");
  if (!TRANSITIONS.get(op.state)?.has(to)) return no(`${op.state} -> ${to} is not an allowed transition`);
  const ev: Evidence = { ...op.evidence, ...input.evidence };
  const need = (cond: unknown, why: string): GuardResult => (cond ? { ok: true } : no(why));

  switch (to) {
    case "USER_REVIEW_REQUIRED":
      return need(op.instructions, "validated payment instructions are required before review");
    case "RELAY_READY":
      return need(op.instructions, "instructions must exist before the relay is prepared");
    case "SMART_WALLET_TRANSFER_SUBMITTED":
      return need(op.instructions && op.state === "RELAY_READY", "relay must be ready and instructions validated before value moves");
    case "RELAY_FUNDED":
      return need(ev.relayAssetBalance && toStroopsStrict(ev.relayAssetBalance) >= toStroopsStrict(op.instructions?.amount ?? "0") && toStroopsStrict(op.instructions?.amount ?? "0") > 0n,
        "relay asset balance must cover the instructed amount (verified on-chain)");
    case "ANCHOR_PAYMENT_SUBMITTED":
      return need(op.state === "RELAY_FUNDED" || op.state === "PAYMENT_FAILED", "payment can only be submitted from a funded relay");
    case "ANCHOR_PAYMENT_CONFIRMED":
      return need(ev.paymentTxHash, "payment must be verified on-chain (hash required)");
    case "SWEEP_REVIEW_REQUIRED":
      return need(ev.relayAssetBalance && toStroopsStrict(ev.relayAssetBalance) > 0n, "no remaining relay balance to sweep");
    case "SWEPT":
      return need(ev.sweepTxHash, "sweep must be verified on-chain (hash required)");
    case "COMPLETE":
      if (ev.anchorStatus !== "completed") return no("anchor has not reported the withdrawal as completed");
      if (!ev.paymentTxHash) return no("no verified payment hash");
      if (ev.relayAssetBalance && toStroopsStrict(ev.relayAssetBalance) > 0n) return no("relay still holds funds; sweep first");
      return { ok: true };
    case "RESCUED":
      return need(ev.sweepTxHash && ev.relayAssetBalance !== undefined && toStroopsStrict(ev.relayAssetBalance) === 0n, "rescue requires a verified sweep and an empty relay");
    case "RESCUE_REQUIRED":
      return need(RELAY_EXPOSED.has(op.state) || (ev.relayAssetBalance && toStroopsStrict(ev.relayAssetBalance) > 0n),
        "rescue requires funds in the relay (verified on-chain)");
    case "RESCUE_SUBMITTED": case "RECOVERY_MATERIAL_MISSING": case "PAYMENT_FAILED": case "ANCHOR_TIMEOUT":
      return need(RELAY_EXPOSED.has(op.state), "only meaningful once value may be in the relay");
    case "CANCELLED_BEFORE_FUNDING": case "FAILED_BEFORE_FUNDING":
      return need(!RELAY_EXPOSED.has(op.state) || op.state === "SMART_WALLET_TRANSFER_SUBMITTED", "funds may already be in the relay; use rescue");
    default:
      return { ok: true };
  }
}

export function applyTransition(op: OperationSnapshot, input: TransitionInput): OperationSnapshot {
  const g = checkTransition(op, input);
  if (!g.ok) throw new GangwayError("ILLEGAL_TRANSITION", g.reason, { from: op.state, to: input.to });
  const at = (input.now ?? new Date()).toISOString();
  return {
    ...op,
    state: input.to,
    seq: op.seq + 1,
    evidence: { ...op.evidence, ...input.evidence },
    history: [...op.history, [input.to, at] as [WithdrawalState, string]].slice(-48),
  };
}
