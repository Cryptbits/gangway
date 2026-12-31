import type { OperationView } from "../../server/withdrawals/withdrawal-service";
import type { TimelineEntry } from "../storage/operation-store";

/**
 * Plain-text proof of what actually happened, for pasting into a submission. Built ONLY from recorded operation state:
 * a line appears if and only if its data exists. Nothing is inferred or filled in.
 */
export function evidenceSummary(i: { op: OperationView; wallet?: string; relay: string; timeline: TimelineEntry[]; explorer: string; generatedAt?: Date }): string {
  const { op, explorer } = i; const ins = op.instructions; const e = op.evidence;
  const tx = (h?: string) => (h ? `${explorer}/tx/${h}` : undefined);
  const L: (string | undefined)[] = [
    "Gangway withdrawal evidence (Stellar Testnet)", `Generated: ${(i.generatedAt ?? new Date()).toISOString()}`, `Operation: ${op.operationId}`,
    `Gangway state: ${op.state}${op.anchorStatus ? `  |  anchor status: ${op.anchorStatus}` : ""}`, "",
    ins ? `Amount: ${ins.amount} ${ins.asset.code} (issuer ${ins.asset.issuer})` : undefined,
    i.wallet ? `Passkey smart wallet: ${i.wallet}` : undefined, `Temporary relay: ${i.relay}`,
    ins ? `Anchor destination: ${ins.anchorAccount}` : undefined, ins ? `Memo (${ins.memoType}): ${ins.memo}` : undefined, "",
    tx(e.fundingTxHash) ? `Wallet -> relay (passkey-approved): ${tx(e.fundingTxHash)}` : undefined,
    tx(e.paymentTxHash) ? `Relay -> anchor (classic payment with memo): ${tx(e.paymentTxHash)}` : undefined,
    tx(e.sweepTxHash) ? `Leftover returned to wallet: ${tx(e.sweepTxHash)}` : undefined, "",
    "Timeline:", ...i.timeline.map((t) => `  ${t.at}  ${t.event}${t.txHash ? `  ${tx(t.txHash)}` : ""}`),
    "", op.state === "COMPLETE" ? "The anchor reported this withdrawal as completed." : "Not complete: an on-chain payment alone is not a completed withdrawal.",
  ];
  return L.filter((x) => x !== undefined).join("\n");
}
