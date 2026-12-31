import { describe, it, expect } from "vitest";
import { Address, Keypair, xdr } from "@stellar/stellar-sdk";
import { checkChallengeFootprint } from "../../src/protocol/sep45-simulation";
import { CLIENT_C, WEB_AUTH_CONTRACT } from "../fixtures/sep45";

// FIXTURES: locally-built ledger keys; verifies the policy, not live RPC output.
const SERVER_G = "GCDNJUBQSX7AJWLJACMJ7I4BC3Z47BQUTMHEICZLE6MU4KQBRYG5JY6B";
const exp = { clientAccount: CLIENT_C, serverAccount: SERVER_G, webAuthContractId: WEB_AUTH_CONTRACT };
const nonceKey = (addr: string) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(addr).toScAddress(), key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: 1n })), durability: xdr.ContractDataDurability.temporary }));
const instanceKey = (addr: string) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(addr).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent }));
const otherData = (addr: string) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(addr).toScAddress(), key: xdr.ScVal.scvSymbol("balance"), durability: xdr.ContractDataDurability.persistent }));

describe("SEP-45 simulation footprint policy", () => {
  it("accepts client+server nonces and the web-auth instance", () =>
    expect(checkChallengeFootprint([nonceKey(CLIENT_C), nonceKey(SERVER_G), instanceKey(WEB_AUTH_CONTRACT)], exp)).toEqual([]));
  it("rejects nonce keys of other accounts", () => expect(checkChallengeFootprint([nonceKey(WEB_AUTH_CONTRACT)], exp)).toHaveLength(1));
  it("rejects an instance key of an unexpected contract", () => expect(checkChallengeFootprint([instanceKey(CLIENT_C)], exp)).toHaveLength(1));
  it("rejects arbitrary contract data (side effects)", () => expect(checkChallengeFootprint([otherData(CLIENT_C)], exp)).toHaveLength(1));
  it("rejects non-contract-data entries such as account entries", () =>
    expect(checkChallengeFootprint([xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(SERVER_G).xdrAccountId() }))], exp)).toHaveLength(1));
});
