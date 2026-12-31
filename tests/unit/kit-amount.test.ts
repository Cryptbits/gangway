import { describe, it, expect } from "vitest";
import { toKitAmount } from "../../src/domain/amounts";
describe("toKitAmount (whole token units, exact or refuse)", () => {
  it("canonicalises anchor-style amounts", () => { expect(toKitAmount("25.0000000")).toBe(25); expect(toKitAmount("5.10")).toBe(5.1); expect(toKitAmount("0.1234567")).toBe(0.1234567); expect(toKitAmount("1000")).toBe(1000); });
  it("refuses zero, negatives, exponents, >7 decimals and junk", () => { for (const bad of ["0", "0.0000000", "-1", "1e3", "1.12345678", "", "abc", " 5"]) expect(() => toKitAmount(bad), bad).toThrow(); });
  it("refuses amounts whose float form is not the exact decimal (would corrupt the transfer)", () => { expect(() => toKitAmount("0.0000001")).toThrow(/exactly/); expect(() => toKitAmount("9007199254740993.1234567")).toThrow(/exactly/); });
});
