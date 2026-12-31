import { describe, it, expect } from "vitest";
import { Account, StrKey } from "@stellar/stellar-sdk";
import { getTestFunds } from "../../src/client/stellar/test-funds";

describe("getTestFunds", () => {
  it("says so plainly, and submits nothing, when the exchange has no offer", async () => {
    let submitted = 0;
    const run = getTestFunds({
      ports: { classic: { friendbot: async () => undefined } } as never, horizonUrl: "", amount: "10",
      wallet: StrKey.encodeContract(Buffer.alloc(32, 1)), asset: { code: "USDC", issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" },
      horizon: {
        loadAccount: async (id: string) => new Account(id, "1"),
        strictReceivePaths: () => ({ call: async () => ({ records: [] }) }),
        submitTransaction: async () => { submitted++; },
      } as never,
    });
    await expect(run).rejects.toThrow(/no USDC on offer/);
    expect(submitted).toBe(0);
  });
});
