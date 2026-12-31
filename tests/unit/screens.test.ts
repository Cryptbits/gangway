import { describe, it, expect } from "vitest";
import { STATES } from "../../src/domain/state-machine/withdrawal-state";
import { screenFor, stepFor } from "../../src/client/flow/screens";
import { STATE_COPY } from "../../src/client/flow/errors";

describe("screen mapping", () => {
  it("every withdrawal state has a screen and user-facing copy (no silent fall-through)", () => {
    for (const s of STATES) { expect(screenFor({ op: { state: s }, recoveryAcked: true }), s).toBeTruthy(); if (!["DRAFT", "ANCHOR_CAPABILITIES_VERIFIED", "AUTHENTICATED"].includes(s)) expect(STATE_COPY[s], s).toBeDefined(); }
  });
  it("forces the recovery-code screen before anything else, and never marks COMPLETE early", () => {
    expect(screenFor({ op: { state: "ANCHOR_WITHDRAWAL_CREATED" }, recoveryCode: "x", recoveryAcked: false })).toBe("save_code");
    expect(screenFor({ op: { state: "ANCHOR_PAYMENT_CONFIRMED" }, recoveryAcked: true })).toBe("processing");   // on-chain payment != complete
    expect(screenFor({ op: { state: "COMPLETE" }, recoveryAcked: true })).toBe("complete");
    expect(stepFor("processing")).toBe(4); expect(stepFor("complete")).toBe(5);
  });
});
