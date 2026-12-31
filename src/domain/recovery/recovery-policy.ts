import { toStroopsStrict } from "../amounts";
import { RELAY_EXPOSED, TERMINAL, type WithdrawalState } from "../state-machine/withdrawal-state";

export type VaultStatus = "unlocked" | "locked" | "missing" | "corrupt";
export type SafeAction = "WAIT_AND_REFRESH" | "UNLOCK_VAULT" | "RETRY_PAYMENT" | "SWEEP_TO_WALLET" | "EXPLAIN_LIMITATION" | "CLOSE_OPERATION" | "NONE";

export interface RelayFacts {
  relayExists: boolean;
  hasTrustline: boolean;
  relayAssetBalance: string;
  state: WithdrawalState;
  paymentConfirmed: boolean;
  vault: VaultStatus;
  sweepPending?: boolean;
}
export interface Diagnosis {
  situation: "NOT_FUNDED" | "FUNDED_NOT_PAID" | "PAID_ANCHOR_PENDING" | "SWEEP_PENDING" | "FUNDS_REMAIN" | "EMPTY_AND_CLOSED" | "RECOVERY_IMPOSSIBLE" | "NOTHING_TO_DO";
  headline: string;
  detail: string;
  /** Only actions that are safe in this exact situation. The UI must not offer anything else. */
  actions: SafeAction[];
}

/** Pure decision table behind Journey C. Never promises recovery the user cannot perform. */
export function diagnoseRelay(f: RelayFacts): Diagnosis {
  const bal = toStroopsStrict(f.relayAssetBalance || "0");
  const holdsFunds = bal > 0n;
  if (f.sweepPending) return { situation: "SWEEP_PENDING", headline: "A return transfer is awaiting confirmation", detail: "Refresh to check the network. Do not start another sweep until this one resolves.", actions: ["WAIT_AND_REFRESH"] };
  if (holdsFunds && (f.vault === "missing" || f.vault === "corrupt"))
    return { situation: "RECOVERY_IMPOSSIBLE", headline: "Recovery material is unavailable", detail: "The relay holds funds but its key cannot be read. Gangway's servers never held this key and cannot recover it. Restore your exported recovery file if you have one.", actions: ["EXPLAIN_LIMITATION"] };
  if (holdsFunds && f.vault === "locked")
    return { situation: f.paymentConfirmed ? "FUNDS_REMAIN" : "FUNDED_NOT_PAID", headline: "Unlock your recovery vault to continue", detail: "The relay holds funds and its key is encrypted on this device.", actions: ["UNLOCK_VAULT"] };
  if (!f.relayExists || (!holdsFunds && !f.paymentConfirmed && !RELAY_EXPOSED.has(f.state)))
    return { situation: "NOT_FUNDED", headline: "Nothing has left your wallet", detail: "The relay holds no funds for this operation.", actions: ["CLOSE_OPERATION"] };
  if (holdsFunds && !f.paymentConfirmed)
    return { situation: "FUNDED_NOT_PAID", headline: "Funds are in the relay and the anchor has not been paid", detail: "You can retry the exact anchor payment or return the funds to your wallet.", actions: ["RETRY_PAYMENT", "SWEEP_TO_WALLET"] };
  if (holdsFunds && f.paymentConfirmed)
    return { situation: "FUNDS_REMAIN", headline: "Payment confirmed; some funds remain in the relay", detail: "Review a sweep of the remaining balance back to your wallet.", actions: ["SWEEP_TO_WALLET"] };
  if (!holdsFunds && f.paymentConfirmed && !TERMINAL.has(f.state))
    return { situation: "PAID_ANCHOR_PENDING", headline: "Payment confirmed; waiting for the anchor", detail: "An on-chain payment is not the same as a completed withdrawal. Refresh to see the anchor's status.", actions: ["WAIT_AND_REFRESH"] };
  return { situation: "EMPTY_AND_CLOSED", headline: "The relay is empty", detail: "Nothing remains to recover.", actions: ["CLOSE_OPERATION"] };
}
