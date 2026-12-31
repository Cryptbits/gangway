import { describe, it, expect } from "vitest";
import { Account, Address, Keypair, StrKey, Transaction, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { SHARED_DEPLOYER, checkSponsoredCall } from "../../src/server/relayer/policy";
import { MAX_FEE_STROOPS, submitSponsored, type SponsorDeps } from "../../src/server/relayer/sponsor";
import { SMART_ACCOUNT_TESTNET as SA } from "../../src/shared/constants";

const WALLET = StrKey.encodeContract(Buffer.alloc(32, 7));
const OTHER = StrKey.encodeContract(Buffer.alloc(32, 9));
const policy = { accountWasmHash: SA.accountWasmHash, tokenContracts: new Set<string>([SA.nativeTokenSac]) };
const b64 = (x: { toXdr(f: "base64"): string }) => x.toXdr("base64");

const creds = (who: string) => xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
  address: Address.fromString(who).toScAddress(), nonce: 1n, signatureExpirationLedger: 100, signature: xdr.ScVal.scvVoid(),
}));
const entry = (c: xdr.SorobanCredentials, fn: xdr.SorobanAuthorizedFunction) =>
  new xdr.SorobanAuthorizationEntry({ credentials: c, rootInvocation: new xdr.SorobanAuthorizedInvocation({ function: fn, subInvocations: [] }) });

function deploy(o: { wasm?: string; signer?: string } = {}) {
  const create = new xdr.CreateContractArgsV2({
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({ address: Address.fromString(SHARED_DEPLOYER).toScAddress(), salt: Buffer.alloc(32, 1) })),
    executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(o.wasm ?? SA.accountWasmHash, "hex")),
    constructorArgs: [],
  });
  return { func: b64(xdr.HostFunction.hostFunctionTypeCreateContractV2(create)), auth: [b64(entry(creds(o.signer ?? SHARED_DEPLOYER), xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(create)))] };
}
function transfer(o: { token?: string; fn?: string; from?: string; signer?: string; credentials?: xdr.SorobanCredentials } = {}) {
  const from = o.from ?? WALLET;
  const call = new xdr.InvokeContractArgs({
    contractAddress: Address.fromString(o.token ?? SA.nativeTokenSac).toScAddress(), functionName: o.fn ?? "transfer",
    args: [new Address(from).toScVal(), new Address(OTHER).toScVal(), nativeToScVal(1n, { type: "i128" })],
  });
  return { func: b64(xdr.HostFunction.hostFunctionTypeInvokeContract(call)), auth: [b64(entry(o.credentials ?? creds(o.signer ?? from), xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call)))] };
}

describe("sponsorship policy", () => {
  it("accepts the pinned wallet deployment and an approved transfer", () => {
    expect(checkSponsoredCall(deploy(), policy).kind).toBe("deploy");
    expect(checkSponsoredCall(transfer(), policy).kind).toBe("transfer");
  });
  it.each([
    ["another WASM", deploy({ wasm: "ab".repeat(32) })],
    ["another deploy signer", deploy({ signer: Keypair.random().publicKey() })],
    ["an unapproved token", transfer({ token: OTHER })],
    ["a non-transfer function", transfer({ fn: "approve" })],
    ["a classic account as sender", transfer({ from: Keypair.random().publicKey() })],
    ["someone else authorising", transfer({ signer: OTHER })],
    ["source-account credentials", transfer({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount() })],
    ["no authorization", { func: transfer().func, auth: [] }],
    ["garbage", { func: "nope", auth: ["nope"] }],
    ["a signed envelope", { xdr: "AAAA" }],
  ])("refuses %s", (_n, body) => {
    expect(() => checkSponsoredCall(body, policy)).toThrow(/Sponsorship refused/);
  });
});

function deps(o: { fee?: string; status?: string; missing?: boolean } = {}) {
  const feePayer = Keypair.random(); const sent: Transaction[] = []; const funded: string[] = []; let exists = !o.missing;
  const d: SponsorDeps = {
    feePayer, sleep: async () => undefined, fund: async (id) => { funded.push(id); exists = true; },
    rpc: {
      async getAccount(id) { if (!exists) throw new Error("Account not found"); return new Account(id, "1"); },
      async prepareTransaction(tx) { if (o.fee) Object.defineProperty(tx, "fee", { value: o.fee }); return tx; },
      async sendTransaction(tx) { sent.push(tx); return { status: o.status ?? "PENDING", hash: "cd".repeat(32) }; },
      async getTransaction() { return { status: "SUCCESS" }; },
    },
  };
  return { d, sent, funded, feePayer };
}

describe("sponsored submission", () => {
  it("signs with the fee payer, funding it first if it does not exist", async () => {
    const w = deps({ missing: true });
    expect(await submitSponsored(checkSponsoredCall(deploy(), policy), w.d)).toEqual({ hash: "cd".repeat(32) });
    expect(w.funded).toEqual([w.feePayer.publicKey()]);
    expect(w.sent[0]!.source).toBe(w.feePayer.publicKey());
    expect(w.sent[0]!.signatures).toHaveLength(1);
  });
  it("never submits above the fee cap", async () => {
    const w = deps({ fee: String(MAX_FEE_STROOPS + 1n) });
    await expect(submitSponsored(checkSponsoredCall(transfer(), policy), w.d)).rejects.toThrow(/fee/);
    expect(w.sent).toHaveLength(0);
  });
  it("reports a rejected submission as a failure", async () => {
    await expect(submitSponsored(checkSponsoredCall(transfer(), policy), deps({ status: "ERROR" }).d)).rejects.toThrow(/did not accept/);
  });
});
