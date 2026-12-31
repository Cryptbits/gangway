import { describe, expect, it } from "vitest";
import { pickContextRuleIds, type RuleLike } from "../../src/client/wallet/context-rules";

const WEB_AUTH = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const OTHER = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const def = (id: number, valid_until?: number): RuleLike => ({ id, context_type: { tag: "Default" }, valid_until });
const call = (id: number, c: string): RuleLike => ({ id, context_type: { tag: "CallContract", values: [c] } });

describe("pickContextRuleIds", () => {
  it("uses the Default rule of a freshly created wallet", () => expect(pickContextRuleIds([def(0)], WEB_AUTH, 100)).toEqual([0]));
  it("prefers a rule scoped to the web-auth contract over Default", () => expect(pickContextRuleIds([def(0), call(3, WEB_AUTH)], WEB_AUTH, 100)).toEqual([3]));
  it("ignores rules scoped to other contracts", () => expect(pickContextRuleIds([def(0), call(3, OTHER)], WEB_AUTH, 100)).toEqual([0]));
  it("skips expired rules", () => expect(pickContextRuleIds([def(0, 50), def(2)], WEB_AUTH, 100)).toEqual([2]));
  it("is deterministic: lowest id among equals", () => expect(pickContextRuleIds([def(5), def(1), def(3)], WEB_AUTH, 100)).toEqual([1]));
  it("throws instead of guessing when nothing is eligible", () => {
    expect(() => pickContextRuleIds([call(1, OTHER)], WEB_AUTH, 100)).toThrow(/no active rule/);
    expect(() => pickContextRuleIds([], WEB_AUTH, 100)).toThrow();
  });
});
