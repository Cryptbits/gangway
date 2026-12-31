// FIXTURE challenge + FAKE RPC server returning REAL SDK footprint objects. Proves our request shape and our reading of
// the response against SDK 17.5; it does not prove what a live RPC returns for the anchor's real web-auth contract.
import { describe, it, expect } from "vitest";
import { Address, Keypair, SorobanDataBuilder, StrKey, xdr, type rpc } from "@stellar/stellar-sdk";
import { simulateChallengeFootprint } from "../../src/protocol/sep45-simulation";
import { TESTNET_PASSPHRASE } from "../../src/shared/constants";
import { CLIENT_C, WEB_AUTH_CONTRACT, makeChallenge } from "../fixtures/sep45";

const server = Keypair.random();
const nonce = (addr: string) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(addr).toScAddress(), key: xdr.ScVal.scvLedgerKeyNonce(new xdr.ScNonceKey({ nonce: 1n })), durability: xdr.ContractDataDurability.temporary }));
const exp = { clientAccount: CLIENT_C, serverAccount: server.publicKey(), webAuthContractId: WEB_AUTH_CONTRACT };

function fakeRpc(respond: (mode: unknown) => unknown) {
  const seen: { mode?: unknown; calls: number } = { calls: 0 };
  const s = { getNetwork: async () => ({ passphrase: TESTNET_PASSPHRASE }), simulateTransaction: async (_tx: unknown, _lee: unknown, mode: unknown) => { seen.calls++; seen.mode = mode; return respond(mode); } };
  return { server: s as unknown as rpc.Server, seen };
}
const ok = (keys: xdr.LedgerKey[]) => ({ transactionData: new SorobanDataBuilder().setReadWrite(keys), minResourceFee: "1", latestLedger: 1, id: "x" });

describe("simulateChallengeFootprint", () => {
  it("REGRESSION: simulates in `record` mode, because the client entry is unsigned and `enforce` would reject every real challenge", async () => {
    const { b64 } = await makeChallenge({ server, client: CLIENT_C });
    const r = fakeRpc(() => ok([nonce(CLIENT_C), nonce(server.publicKey())]));
    expect(await simulateChallengeFootprint(r.server, b64, exp)).toEqual([]);
    expect(r.seen).toMatchObject({ mode: "record", calls: 1 });
  });
  it("reads the footprint from real SDK objects and flags unexpected writes", async () => {
    const { b64 } = await makeChallenge({ server, client: CLIENT_C });
    const stranger = StrKey.encodeContract(Buffer.alloc(32, 9));
    const problems = await simulateChallengeFootprint(fakeRpc(() => ok([nonce(CLIENT_C), nonce(stranger)])).server, b64, exp);
    expect(problems).toHaveLength(1); expect(problems[0]).toContain("nonce key for unexpected account");
  });
  it("fails closed when the simulation itself errors", async () => {
    const { b64 } = await makeChallenge({ server, client: CLIENT_C });
    expect(await simulateChallengeFootprint(fakeRpc(() => ({ error: "HostError: Error(Contract, #3)", id: "x", latestLedger: 1 })).server, b64, exp)).toEqual(["simulation failed: HostError: Error(Contract, #3)"]);
  });
});
