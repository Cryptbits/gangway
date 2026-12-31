/** Turns any thrown thing into something a person can act on. Pure; never echoes unvetted anchor text beyond what the API already sanitised. */
export interface UiError { code?: string; title: string; message: string; hint?: string; retryable: boolean }

const BY_CODE: Record<string, { title: string; retryable: boolean }> = {
  ANCHOR_UNREACHABLE: { title: "Can't reach the anchor", retryable: true },
  ANCHOR_BAD_RESPONSE: { title: "The anchor sent something unexpected", retryable: true },
  ANCHOR_REJECTED: { title: "The anchor declined the request", retryable: false },
  CAPABILITY_UNKNOWN: { title: "This anchor isn't verified for withdrawals yet", retryable: true },
  CAPABILITY_UNSUPPORTED: { title: "This anchor doesn't support this withdrawal", retryable: false },
  AMOUNT_OUT_OF_BOUNDS: { title: "That amount isn't allowed", retryable: false },
  UNAUTHENTICATED: { title: "Sign in again", retryable: true },
  INVALID_OPERATION_TOKEN: { title: "This session has expired", retryable: false },
  INSTRUCTIONS_INVALID: { title: "The payment instructions failed safety checks", retryable: false },
  INSTRUCTIONS_NOT_READY: { title: "The anchor isn't ready yet", retryable: true },
  CHALLENGE_INVALID: { title: "The anchor's login challenge failed verification", retryable: false },
  NETWORK_UNREACHABLE: { title: "Can't reach the Stellar network", retryable: true },
  TX_NOT_FOUND: { title: "The network hasn't shown that transaction yet", retryable: true },
  TX_VERIFICATION_FAILED: { title: "A transaction didn't verify", retryable: true },
  RELAY_NOT_READY: { title: "The temporary relay isn't ready", retryable: true },
  ILLEGAL_TRANSITION: { title: "That step isn't available right now", retryable: true },
  RATE_LIMITED: { title: "Too many requests", retryable: true },
  WALLET_DEPLOYMENT_PENDING: { title: "Your wallet is still being deployed", retryable: true },
  WALLET_DEPLOYMENT_FAILED: { title: "Your wallet couldn’t be set up", retryable: true },
  WALLET_NOT_DEPLOYED: { title: "This passkey has no deployed wallet", retryable: true },
  WALLET_CANCELLED: { title: "Passkey prompt cancelled", retryable: true },
  RESCUE_NOT_AVAILABLE: { title: "Nothing to recover", retryable: false },
};

const clean = (s: unknown, n = 400) => (typeof s === "string" ? s.replace(/[^\x20-\x7E]/g, "").slice(0, n) : "");

export function describeError(e: unknown): UiError {
  const o = (e ?? {}) as { code?: unknown; message?: unknown; details?: unknown; name?: unknown };
  const code = typeof o.code === "string" ? o.code : undefined;
  const details = (typeof o.details === "object" && o.details !== null ? o.details : {}) as Record<string, unknown>;
  const msg = clean(o.message) || "Something went wrong.";

  if (o.name === "NotAllowedError") return { code: "WALLET_CANCELLED", title: "Passkey prompt cancelled", message: "Nothing was changed. Try again when you're ready.", retryable: true };
  const known = code ? BY_CODE[code] : undefined;
  const hint = clean(details.hint, 600) || (details.reason ? `Reason: ${clean(details.reason, 300)}` : undefined);
  if (known) return { code, title: known.title, message: msg, hint: hint || undefined, retryable: known.retryable };
  return { code, title: "Something went wrong", message: msg, hint: hint || undefined, retryable: true };
}

/** Plain-language label for each anchor/withdrawal state shown to the user. */
export const STATE_COPY: Record<string, { label: string; tone: "info" | "action" | "good" | "bad" }> = {
  ANCHOR_WITHDRAWAL_CREATED: { label: "Waiting for you to finish in the anchor's window", tone: "action" },
  USER_REVIEW_REQUIRED: { label: "Ready for your review", tone: "action" },
  RELAY_READY: { label: "Relay ready", tone: "info" },
  SMART_WALLET_TRANSFER_SUBMITTED: { label: "Moving funds to the relay", tone: "info" },
  RELAY_FUNDED: { label: "Relay funded, anchor not paid yet", tone: "info" },
  ANCHOR_PAYMENT_SUBMITTED: { label: "Payment submitted", tone: "info" },
  ANCHOR_PAYMENT_CONFIRMED: { label: "Payment confirmed on-chain; the anchor has not finished", tone: "info" },
  ANCHOR_PROCESSING: { label: "The anchor is processing your withdrawal", tone: "info" },
  SWEEP_REVIEW_REQUIRED: { label: "Funds left in the relay: your decision", tone: "action" },
  SWEPT: { label: "Leftover funds returned to your wallet", tone: "good" },
  COMPLETE: { label: "Completed (reported by the anchor)", tone: "good" },
  ANCHOR_REJECTED: { label: "The anchor ended this withdrawal", tone: "bad" },
  PAYMENT_FAILED: { label: "The payment failed", tone: "bad" },
  ANCHOR_TIMEOUT: { label: "The anchor is taking longer than expected", tone: "bad" },
  RESCUE_REQUIRED: { label: "Funds may need to be returned to your wallet", tone: "action" },
  RESCUE_SUBMITTED: { label: "Returning funds to your wallet", tone: "info" },
  RESCUED: { label: "Funds returned to your wallet", tone: "good" },
  RECOVERY_MATERIAL_MISSING: { label: "Recovery material is missing", tone: "bad" },
  MANUAL_REVIEW_REQUIRED: { label: "Needs manual review", tone: "bad" },
  CANCELLED_BEFORE_FUNDING: { label: "Cancelled. Nothing was moved", tone: "info" },
  FAILED_BEFORE_FUNDING: { label: "Stopped. Nothing was moved", tone: "info" },
  UNSUPPORTED: { label: "Not supported", tone: "bad" },
};
