import { Address, Asset, StrKey, rpc, xdr } from "@stellar/stellar-sdk";

/**
 * Read-only checks that prove (or disprove) that the contracts Gangway depends on really exist on the target network.
 *
 * Nothing in this module signs, holds a key, or writes to the network. A computed contract ID is never treated as
 * evidence of deployment: every "pass" below is backed by a ledger entry that was actually read from the RPC.
 */

export type CheckStatus = "pass" | "fail" | "warn";
export interface CheckResult {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  /** What the operator should do next when the check did not pass. */
  fix?: string;
  data?: Record<string, string | number | boolean | null>;
}

/** The only ledger access these checks need. Implemented over the real RPC and over fakes in tests. */
export interface LedgerReader {
  read(key: xdr.LedgerKey): Promise<{ entry: { val: xdr.LedgerEntryData; liveUntilLedgerSeq?: number | undefined } | null; latestLedger: number }>;
}

export function rpcLedgerReader(server: rpc.Server): LedgerReader {
  return {
    async read(key) {
      const r = await server.getLedgerEntries(key);
      const e = r.entries[0];
      return { entry: e ? { val: e.val, liveUntilLedgerSeq: e.liveUntilLedgerSeq } : null, latestLedger: r.latestLedger };
    },
  };
}

/** ~5 s per ledger. */
export const LEDGERS_PER_DAY = 17_280;
export const MIN_HEALTHY_TTL_DAYS = 7;

export type ContractInstanceInfo =
  | { exists: false; latestLedger: number }
  | { exists: true; kind: "wasm"; wasmHash: string; liveUntil: number | null; latestLedger: number }
  | { exists: true; kind: "stellar_asset"; liveUntil: number | null; latestLedger: number }
  | { exists: true; kind: "other"; liveUntil: number | null; latestLedger: number };

const instanceKey = (contractId: string): xdr.LedgerKey =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: new Address(contractId).toScAddress(),
    key: xdr.ScVal.scvLedgerKeyContractInstance(),
    durability: xdr.ContractDataDurability.persistent,
  }));

const codeKey = (wasmHashHex: string): xdr.LedgerKey =>
  xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHashHex, "hex") }));

const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");

/** Reads a contract instance entry and says what code it runs (a WASM hash, or the built-in Stellar Asset Contract). */
export async function readContractInstance(reader: LedgerReader, contractId: string): Promise<ContractInstanceInfo> {
  const { entry, latestLedger } = await reader.read(instanceKey(contractId));
  if (!entry) return { exists: false, latestLedger };
  const liveUntil = entry.liveUntilLedgerSeq ?? null;
  if (entry.val.type !== "contractData") return { exists: true, kind: "other", liveUntil, latestLedger };
  const val = entry.val.contractData.val;
  if (val.type !== "scvContractInstance") return { exists: true, kind: "other", liveUntil, latestLedger };
  const exec = val.instance.executable;
  if (exec.type === "contractExecutableWasm") return { exists: true, kind: "wasm", wasmHash: hex(exec.wasmHash.value), liveUntil, latestLedger };
  if (exec.type === "contractExecutableStellarAsset") return { exists: true, kind: "stellar_asset", liveUntil, latestLedger };
  return { exists: true, kind: "other", liveUntil, latestLedger };
}

const ttlDays = (liveUntil: number | null, latest: number): number | null =>
  liveUntil === null ? null : Math.round(((liveUntil - latest) / LEDGERS_PER_DAY) * 10) / 10;

const isHash = (s: string) => /^[0-9a-f]{64}$/i.test(s);

/** The smart-account WASM that the Smart Account Kit instantiates for every new wallet must be uploaded and live. */
export async function checkAccountWasm(reader: LedgerReader, wasmHash: string): Promise<CheckResult> {
  const base = { id: "account-wasm", label: "Smart account WASM is uploaded and live" };
  if (!isHash(wasmHash)) return { ...base, status: "fail", detail: `NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH is not a 32-byte hex hash: "${wasmHash}"`, fix: "Copy the hash from .env.example." };
  const { entry, latestLedger } = await reader.read(codeKey(wasmHash.toLowerCase()));
  if (!entry) {
    return {
      ...base, status: "fail", data: { wasmHash },
      detail: `No live contract code with hash ${wasmHash} on this network. Either the network was reset, or the code entry expired (archived).`,
      fix: `Try restoring it: stellar contract restore --wasm-hash ${wasmHash} --source-account <your-identity> --network testnet. If the hash cannot be found at all, send me this output: the account code has to be re-uploaded from the stellar-accounts v0.8.0 source.`,
    };
  }
  const days = ttlDays(entry.liveUntilLedgerSeq ?? null, latestLedger);
  if (days !== null && days < MIN_HEALTHY_TTL_DAYS) {
    return {
      ...base, status: "warn", data: { wasmHash, daysRemaining: days },
      detail: `The code exists but expires in about ${days} days. Wallet creation fails once it expires.`,
      fix: `Extend it: stellar contract extend --wasm-hash ${wasmHash} --ledgers-to-extend 500000 --source-account <your-identity> --network testnet`,
    };
  }
  return { ...base, status: "pass", data: { wasmHash, daysRemaining: days }, detail: `Live on-chain${days === null ? "" : `, about ${days} days of lifetime remaining`}.` };
}

/** The WebAuthn verifier that validates passkey signatures inside every smart wallet. */
export async function checkWebauthnVerifier(reader: LedgerReader, contractId: string): Promise<CheckResult> {
  const base = { id: "webauthn-verifier", label: "WebAuthn verifier contract is deployed" };
  if (!StrKey.isValidContract(contractId)) return { ...base, status: "fail", detail: `NEXT_PUBLIC_WEBAUTHN_VERIFIER is not a valid contract address: "${contractId}"`, fix: "Copy the address from .env.example." };
  const info = await readContractInstance(reader, contractId);
  if (!info.exists) return { ...base, status: "fail", data: { contractId }, detail: `No contract instance at ${contractId} on this network.`, fix: "The verifier address in .env.example may predate a testnet reset. Send me this output." };
  if (info.kind !== "wasm") return { ...base, status: "fail", data: { contractId }, detail: `${contractId} exists but is not a WASM contract (it is ${info.kind}).` };
  const days = ttlDays(info.liveUntil, info.latestLedger);
  const warn = days !== null && days < MIN_HEALTHY_TTL_DAYS;
  return {
    ...base, status: warn ? "warn" : "pass", data: { contractId, wasmHash: info.wasmHash, daysRemaining: days },
    detail: warn ? `Deployed, but its instance expires in about ${days} days.` : `Deployed, running WASM ${info.wasmHash}.`,
    ...(warn ? { fix: `stellar contract extend --id ${contractId} --ledgers-to-extend 500000 --source-account <your-identity> --network testnet` } : {}),
  };
}

/** The XLM Stellar Asset Contract. Its ID is deterministic, so the configured value is checked against the computed one. */
export async function checkNativeSac(reader: LedgerReader, configured: string, networkPassphrase: string): Promise<CheckResult> {
  const base = { id: "native-sac", label: "XLM asset contract is deployed" };
  const computed = Asset.native().contractId(networkPassphrase);
  if (configured !== computed) {
    return { ...base, status: "fail", data: { configured, computed }, detail: `NEXT_PUBLIC_NATIVE_SAC (${configured}) does not match the XLM contract ID for this network (${computed}).`, fix: `Set NEXT_PUBLIC_NATIVE_SAC=${computed} in .env.local.` };
  }
  const info = await readContractInstance(reader, computed);
  if (!info.exists) return { ...base, status: "fail", data: { contractId: computed }, detail: `The XLM contract ${computed} is not deployed on this network.`, fix: `stellar contract asset deploy --asset native --source-account <your-identity> --network testnet` };
  if (info.kind !== "stellar_asset") return { ...base, status: "fail", data: { contractId: computed }, detail: `${computed} exists but is not a Stellar Asset Contract.` };
  return { ...base, status: "pass", data: { contractId: computed }, detail: `Deployed and matches the configured ID.` };
}

/** The SAC for an anchor asset (e.g. SRT). Needed so the smart wallet can hold the asset and move it to the relay. */
export async function checkAssetSac(reader: LedgerReader, asset: { code: string; issuer: string }, networkPassphrase: string): Promise<CheckResult> {
  const label = `${asset.code} asset contract is deployed`;
  const id = `asset-sac:${asset.code}`;
  const contractId = new Asset(asset.code, asset.issuer).contractId(networkPassphrase);
  const info = await readContractInstance(reader, contractId);
  if (!info.exists) {
    return {
      id, label, status: "fail", data: { contractId, issuer: asset.issuer },
      detail: `The computed contract ID is ${contractId}, but nothing is deployed there yet.`,
      fix: "Run: npm run contracts:deploy-sac -- --source <your-stellar-cli-identity>",
    };
  }
  if (info.kind !== "stellar_asset") return { id, label, status: "fail", data: { contractId }, detail: `${contractId} exists but is not a Stellar Asset Contract.` };
  return { id, label, status: "pass", data: { contractId, issuer: asset.issuer }, detail: `Deployed at ${contractId}.` };
}

/** Optional: a smart wallet's contract instance exists and runs code the app accepts. */
export async function checkWallet(reader: LedgerReader, contractId: string, acceptedWasmHashes: string[]): Promise<CheckResult> {
  const base = { id: `wallet:${contractId}`, label: "Smart wallet is deployed and runs accepted code" };
  if (!StrKey.isValidContract(contractId)) return { ...base, status: "fail", detail: `"${contractId}" is not a contract address (expected C…).` };
  const info = await readContractInstance(reader, contractId);
  if (!info.exists) return { ...base, status: "fail", data: { contractId }, detail: "No contract instance at this address. The wallet was predicted but never deployed.", fix: "Open the app and use “Finish setting up your wallet”." };
  if (info.kind !== "wasm") return { ...base, status: "fail", data: { contractId }, detail: `The contract is a ${info.kind}, not a smart account.` };
  const accepted = acceptedWasmHashes.map((h) => h.toLowerCase());
  if (!accepted.includes(info.wasmHash)) return { ...base, status: "fail", data: { contractId, wasmHash: info.wasmHash }, detail: `The wallet runs WASM ${info.wasmHash}, which this app does not accept.` };
  return { ...base, status: "pass", data: { contractId, wasmHash: info.wasmHash }, detail: `Deployed and running accepted code ${info.wasmHash}.` };
}

export const summarize = (results: CheckResult[]) => ({
  ok: results.every((r) => r.status !== "fail"),
  passed: results.filter((r) => r.status === "pass").length,
  warnings: results.filter((r) => r.status === "warn").length,
  failed: results.filter((r) => r.status === "fail").length,
});
