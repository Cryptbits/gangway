import { describe, expect, it } from "vitest";
import { STATES } from "../../src/domain/state-machine/withdrawal-state";
import { progressFor, showsReturn } from "../../src/client/flow/progress";
import { fmt, fmtGrouped, short } from "../../src/client/format";

describe("progressFor", () => {
  it("covers every state with six steps in a coherent shape: done*, then at most one active/failed, then pending*", () => {
    for (const state of STATES) for (const evidence of [{}, { fundingTxHash: "a".repeat(64) }, { fundingTxHash: "a".repeat(64), paymentTxHash: "b".repeat(64) }]) {
      const steps = progressFor({ state, evidence, instructions: state === "USER_REVIEW_REQUIRED" ? {} : undefined });
      expect(steps).toHaveLength(6);
      const s = steps.map((x) => x.status).join(",");
      expect(s, `${state}`).toMatch(/^(done,)*((active|failed)(,pending)*)?(,pending)*$|^(done,){5}done$/);
      expect(steps.filter((x) => x.status === "active" || x.status === "failed").length).toBeLessThanOrEqual(1);
    }
  });
  it("shows nothing as done that did not happen", () => {
    const s = progressFor({ state: "USER_REVIEW_REQUIRED", evidence: {}, instructions: {} });
    expect(s.map((x) => x.status)).toEqual(["done", "done", "active", "pending", "pending", "pending"]);
  });
  it("an on-chain payment is not a completed withdrawal", () => {
    const s = progressFor({ state: "ANCHOR_PAYMENT_CONFIRMED", evidence: { fundingTxHash: "a".repeat(64), paymentTxHash: "b".repeat(64) } });
    expect(s[4]!.status).toBe("done"); expect(s[5]!.status).toBe("active");
  });
  it("only COMPLETE finishes every step", () => {
    for (const state of STATES) expect(progressFor({ state, evidence: {} }).every((x) => x.status === "done")).toBe(state === "COMPLETE");
  });
  it("attaches transaction hashes only where they exist", () => {
    const s = progressFor({ state: "ANCHOR_PROCESSING", evidence: { fundingTxHash: "a".repeat(64), paymentTxHash: "b".repeat(64) } });
    expect(s.find((x) => x.id === "fund")!.txHash).toBe("a".repeat(64)); expect(s.find((x) => x.id === "pay")!.txHash).toBe("b".repeat(64)); expect(s.find((x) => x.id === "review")!.txHash).toBeUndefined();
  });
  it("a failed payment is flagged on the pay step", () => expect(progressFor({ state: "PAYMENT_FAILED", evidence: { fundingTxHash: "a".repeat(64) } })[4]!.status).toBe("failed"));
  it("a stop after instructions but before funding fails the review step", () => expect(progressFor({ state: "CANCELLED_BEFORE_FUNDING", evidence: {}, instructions: {} })[2]!.status).toBe("failed"));
  it("showsReturn follows leftover-fund states and evidence", () => { expect(showsReturn("SWEEP_REVIEW_REQUIRED", {})).toBe(true); expect(showsReturn("COMPLETE", { sweepTxHash: "c".repeat(64) })).toBe(true); expect(showsReturn("ANCHOR_PROCESSING", {})).toBe(false); });
});

describe("format", () => {
  it("fmt keeps exact value and trims zeros", () => { expect(fmt("25.0000000")).toBe("25.00"); expect(fmt("0.1234567")).toBe("0.1234567"); expect(fmt("7.5000000")).toBe("7.50"); expect(fmt(undefined)).toBe("…"); });
  it("fmtGrouped groups only the whole part", () => { expect(fmtGrouped("1234567.8900000")).toBe("1,234,567.89"); expect(fmtGrouped("12.0000000")).toBe("12.00"); });
  it("short abbreviates long strings only", () => { expect(short("GABCDEFGHIJKLMNOP", 4, 4)).toBe("GABC…MNOP"); expect(short("abc", 4, 4)).toBe("abc"); });
});
