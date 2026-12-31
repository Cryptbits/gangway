import { describe, it, expect } from "vitest";
import { describeError } from "../../src/client/flow/errors";
describe("describeError", () => {
  it("surfaces the transport hint from an unreachable anchor", () => {
    const u = describeError({ code: "ANCHOR_UNREACHABLE", message: "Could not reach the anchor (tls: UNABLE_TO_GET_ISSUER_CERT_LOCALLY)", details: { hint: "use NODE_OPTIONS=--use-system-ca" } });
    expect(u).toMatchObject({ title: "Can't reach the anchor", retryable: true, hint: "use NODE_OPTIONS=--use-system-ca" }); expect(u.message).toContain("UNABLE_TO_GET_ISSUER_CERT_LOCALLY");
  });
  it("shows the deployment reason for wallet failures", () => expect(describeError({ code: "WALLET_DEPLOYMENT_FAILED", message: "x", details: { reason: "tx_bad_seq" } }).hint).toBe("Reason: tx_bad_seq"));
  it("treats a dismissed passkey prompt as harmless", () => expect(describeError(Object.assign(new Error("denied"), { name: "NotAllowedError" }))).toMatchObject({ code: "WALLET_CANCELLED", retryable: true }));
  it("strips control characters and bounds length", () => expect(describeError({ message: "a\u0000b\n" + "z".repeat(900) }).message.length).toBeLessThanOrEqual(400));
  it("never throws on junk", () => { for (const j of [undefined, null, 5, "str", {}]) expect(describeError(j).title).toBeTruthy(); });
});
