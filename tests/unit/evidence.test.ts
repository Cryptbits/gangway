import { describe, it, expect } from "vitest";
import { evidenceSummary } from "../../src/client/flow/evidence";
import type { OperationView } from "../../src/server/withdrawals/withdrawal-service";
const ins = { anchorAccount: "GANCHOR", amount: "25.0000000", memoType: "id", memo: "424242", asset: { code: "SRT", issuer: "GISSUER" } };
const mk = (state: string, evidence = {}): OperationView => ({ operationId: "op1", state, instructions: ins, evidence, anchorStatus: "pending_anchor" } as never);
const base = { relay: "GRELAY", wallet: "CWALLET", timeline: [{ at: "2026-12-27T10:00:00Z", event: "relay.funded", txHash: "aa" }], explorer: "https://x/tx-base", generatedAt: new Date("2026-12-27T12:00:00Z") };
describe("evidenceSummary", () => {
  it("includes exactly the transactions that exist, with the memo, and no completion claim before COMPLETE", () => {
    const t = evidenceSummary({ ...base, op: mk("ANCHOR_PAYMENT_CONFIRMED", { fundingTxHash: "f1", paymentTxHash: "p1" }) });
    expect(t).toContain("Memo (id): 424242"); expect(t).toContain("/tx/f1"); expect(t).toContain("/tx/p1");
    expect(t).not.toContain("Leftover returned"); expect(t).not.toContain("reported this withdrawal as completed"); expect(t).toContain("Not complete");
  });
  it("claims completion only for COMPLETE", () => expect(evidenceSummary({ ...base, op: mk("COMPLETE", { paymentTxHash: "p1", sweepTxHash: "s1" }) })).toContain("The anchor reported this withdrawal as completed."));
  it("never invents hashes", () => expect(evidenceSummary({ ...base, timeline: [], op: mk("USER_REVIEW_REQUIRED") })).not.toMatch(/\/tx\//));
});
