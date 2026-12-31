import type { TimelineEntry } from "../client/storage/operation-store";
import { More, TxLink } from "./primitives";

const LABELS: Record<string, string> = {
  "withdrawal.created": "Withdrawal started with the anchor",
  "anchor.account_param_omitted": "The anchor wouldn’t accept the relay as the payment source, so Gangway continued without naming it",
  "user.confirmed_instructions": "You reviewed the exact payment instructions",
  "relay.account_funded_by_friendbot": "Temporary relay account created (testnet)",
  "relay.trustline_established": "Relay can hold the asset",
  "sac.deployed": "Asset contract deployed",
  "relay.ready": "Relay verified ready",
  "wallet.transfer_to_relay": "Your wallet sent the amount to the relay (passkey-approved)",
  "relay.funded": "Relay funding verified on-chain",
  "relay.payment_success": "Relay paid the anchor",
  "relay.payment_failed": "Payment transaction failed",
  "relay.payment_pending": "Payment submitted, awaiting confirmation",
  "payment.verified": "Payment verified against the anchor’s exact instructions",
  "payment.rejected": "Payment did not match the instructions",
  "relay.sweep_success": "Leftover funds sent back to your wallet",
  "sweep.verified": "Return to your wallet verified on-chain",
  "sweep.rejected": "Return transfer did not verify",
  "rescue.started": "Recovery started",
  "user.cancelled": "You cancelled before any funds moved",
  "recovery.opened": "Operation reopened after an interruption",
};

export const eventLabel = (e: string): string =>
  LABELS[e] ?? (e.startsWith("status.") ? `Anchor status: ${e.slice(7).replaceAll("_", " ")}` : e.replaceAll(".", " "));

/** Only things that actually happened, each with its on-chain proof where one exists. */
export function EvidenceTrail({ timeline, explorer }: { timeline: TimelineEntry[]; explorer: string }) {
  if (!timeline.length) return null;
  return (
    <More summary={`Evidence trail (${timeline.length})`}>
      <ol className="trail">
        {timeline.map((t, i) => (
          <li key={i}>
            <div>{eventLabel(t.event)}</div>
            <div className="sub num">
              {new Date(t.at).toLocaleTimeString()}
              {t.txHash && <> · <TxLink explorer={explorer} hash={t.txHash} /></>}
              {t.detail && !t.event.startsWith("status.") && <> · {t.detail}</>}
            </div>
          </li>
        ))}
      </ol>
    </More>
  );
}
