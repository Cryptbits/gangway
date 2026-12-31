import { describe, expect, it } from "vitest";
import { Address, Asset, Keypair, Networks, StrKey, xdr } from "@stellar/stellar-sdk";
import {
  LEDGERS_PER_DAY, checkAccountWasm, checkAssetSac, checkNativeSac, checkWallet, checkWebauthnVerifier,
  readContractInstance, summarize, type LedgerReader,
} from "../../src/server/stellar/deployment-check";

const PASS = Networks.TESTNET;
const LATEST = 1_000_000;
const WASM = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
const ISSUER = Keypair.random().publicKey();
const contract = (seed: number) => StrKey.encodeContract(Buffer.alloc(32, seed));

type Exec = { wasm: string } | "sac";
function instanceEntry(id: string, exec: Exec, liveUntil: number) {
  const executable = exec === "sac" ? xdr.ContractExecutable.contractExecutableStellarAsset() : xdr.ContractExecutable.contractExecutableWasm(Buffer.from(exec.wasm, "hex"));
  const val = xdr.LedgerEntryData.contractData(new xdr.ContractDataEntry({
    ext: xdr.ExtensionPoint.v0(), contract: new Address(id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent,
    val: xdr.ScVal.scvContractInstance(new xdr.ScContractInstance({ executable, storage: null })),
  }));
  // Round-trip through XDR so the decoder sees exactly what an RPC would hand back.
  return { val: xdr.LedgerEntryData.fromXDR(val.toXDR("base64"), "base64"), liveUntilLedgerSeq: liveUntil };
}
function codeEntry(hashHex: string, liveUntil: number) {
  const val = xdr.LedgerEntryData.contractCode(new xdr.ContractCodeEntry({ ext: xdr.ContractCodeEntryExt.fromXDR(Buffer.from([0, 0, 0, 0])), hash: Buffer.from(hashHex, "hex"), code: Buffer.from([0]) }));
  return { val: xdr.LedgerEntryData.fromXDR(val.toXDR("base64"), "base64"), liveUntilLedgerSeq: liveUntil };
}

/** A fake ledger keyed by the XDR of the LedgerKey the check asks for. */
function ledger(entries: { key: xdr.LedgerKey | "code" | "instance"; id: string; entry: ReturnType<typeof instanceEntry> }[]): LedgerReader {
  const map = new Map<string, ReturnType<typeof instanceEntry>>();
  for (const e of entries) {
    const key = e.key === "code"
      ? xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(e.id, "hex") }))
      : xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract: new Address(e.id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent }));
    map.set(key.toXDR("base64"), e.entry);
  }
  return { async read(key) { return { entry: map.get(key.toXDR("base64")) ?? null, latestLedger: LATEST }; } };
}

const healthy = LATEST + 30 * LEDGERS_PER_DAY;

describe("readContractInstance", () => {
  it("decodes a WASM contract instance and its hash", async () => {
    const id = contract(1);
    const r = ledger([{ key: "instance", id, entry: instanceEntry(id, { wasm: WASM }, healthy) }]);
    expect(await readContractInstance(r, id)).toMatchObject({ exists: true, kind: "wasm", wasmHash: WASM, liveUntil: healthy });
  });
  it("recognises a Stellar Asset Contract", async () => {
    const id = Asset.native().contractId(PASS);
    const r = ledger([{ key: "instance", id, entry: instanceEntry(id, "sac", healthy) }]);
    expect(await readContractInstance(r, id)).toMatchObject({ exists: true, kind: "stellar_asset" });
  });
  it("reports a missing contract as not existing", async () => {
    expect(await readContractInstance(ledger([]), contract(9))).toMatchObject({ exists: false });
  });
});

describe("checkAccountWasm", () => {
  it("passes when the code is live with a healthy lifetime", async () => {
    const r = ledger([{ key: "code", id: WASM, entry: codeEntry(WASM, healthy) }]);
    expect((await checkAccountWasm(r, WASM)).status).toBe("pass");
  });
  it("fails, with a restore hint, when the code is gone (testnet reset or archived)", async () => {
    const res = await checkAccountWasm(ledger([]), WASM);
    expect(res.status).toBe("fail");
    expect(res.fix).toContain("restore");
  });
  it("warns when the code is about to expire", async () => {
    const r = ledger([{ key: "code", id: WASM, entry: codeEntry(WASM, LATEST + 2 * LEDGERS_PER_DAY) }]);
    const res = await checkAccountWasm(r, WASM);
    expect(res.status).toBe("warn");
    expect(res.fix).toContain("extend");
  });
  it("rejects a malformed hash without touching the network", async () => {
    expect((await checkAccountWasm(ledger([]), "nothex")).status).toBe("fail");
  });
});

describe("checkWebauthnVerifier", () => {
  it("passes for a deployed WASM contract", async () => {
    const id = contract(2);
    const r = ledger([{ key: "instance", id, entry: instanceEntry(id, { wasm: "ab".repeat(32) }, healthy) }]);
    expect((await checkWebauthnVerifier(r, id)).status).toBe("pass");
  });
  it("fails when nothing is deployed there", async () => {
    expect((await checkWebauthnVerifier(ledger([]), contract(2))).status).toBe("fail");
  });
  it("fails when the address is not a contract", async () => {
    expect((await checkWebauthnVerifier(ledger([]), Keypair.random().publicKey())).status).toBe("fail");
  });
});

describe("checkNativeSac", () => {
  const native = Asset.native().contractId(PASS);
  it("passes when configured == computed and deployed", async () => {
    const r = ledger([{ key: "instance", id: native, entry: instanceEntry(native, "sac", healthy) }]);
    expect((await checkNativeSac(r, native, PASS)).status).toBe("pass");
  });
  it("fails and prints the right ID when the configured one is wrong", async () => {
    const res = await checkNativeSac(ledger([]), contract(3), PASS);
    expect(res.status).toBe("fail");
    expect(res.fix).toContain(native);
  });
});

describe("checkAssetSac", () => {
  const asset = { code: "SRT", issuer: ISSUER };
  const id = new Asset("SRT", ISSUER).contractId(PASS);
  it("fails (not passes) when the ID is only computed, never deployed", async () => {
    const res = await checkAssetSac(ledger([]), asset, PASS);
    expect(res.status).toBe("fail");
    expect(res.detail).toContain(id);
    expect(res.fix).toContain("contracts:deploy-sac");
  });
  it("passes only once the instance is observed on-chain", async () => {
    const r = ledger([{ key: "instance", id, entry: instanceEntry(id, "sac", healthy) }]);
    expect((await checkAssetSac(r, asset, PASS)).status).toBe("pass");
  });
  it("fails if something other than a SAC sits at that ID", async () => {
    const r = ledger([{ key: "instance", id, entry: instanceEntry(id, { wasm: WASM }, healthy) }]);
    expect((await checkAssetSac(r, asset, PASS)).status).toBe("fail");
  });
});

describe("checkWallet", () => {
  const id = contract(4);
  it("passes for a deployed wallet on an accepted hash", async () => {
    const r = ledger([{ key: "instance", id, entry: instanceEntry(id, { wasm: WASM }, healthy) }]);
    expect((await checkWallet(r, id, [WASM])).status).toBe("pass");
  });
  it("fails for a wallet on code the app does not accept", async () => {
    const r = ledger([{ key: "instance", id, entry: instanceEntry(id, { wasm: "cd".repeat(32) }, healthy) }]);
    expect((await checkWallet(r, id, [WASM])).status).toBe("fail");
  });
  it("fails for a predicted-but-undeployed wallet", async () => {
    expect((await checkWallet(ledger([]), id, [WASM])).status).toBe("fail");
  });
});

describe("summarize", () => {
  it("is ok with warnings but not with failures", () => {
    expect(summarize([{ id: "a", label: "a", status: "warn", detail: "" }]).ok).toBe(true);
    expect(summarize([{ id: "a", label: "a", status: "fail", detail: "" }]).ok).toBe(false);
  });
});
