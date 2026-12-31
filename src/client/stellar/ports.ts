import { Buffer } from "buffer";
import { Account, Address, Asset, Horizon, Operation, TransactionBuilder, rpc, xdr, BASE_FEE, Keypair, type Transaction } from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "../../shared/constants";

export type TxOutcome = "SUCCESS" | "FAILED" | "NOT_FOUND";
export interface AssetRef { code: string; issuer: string }

/** Everything the relay logic needs from the network. Real implementation below; tests supply fakes. */
export interface ClassicPort {
  loadAccount(id: string): Promise<Account>;
  /** null when the account does not exist. */
  balances(id: string, asset: AssetRef): Promise<{ native: string; asset: string; hasTrustline: boolean } | null>;
  submit(txXdr: string): Promise<void>;
  lookup(hash: string): Promise<TxOutcome>;
  friendbot(id: string): Promise<void>;
}
export interface SorobanPort {
  getAccount(id: string): Promise<Account>;
  prepare(tx: Transaction): Promise<Transaction>;
  submit(txXdr: string): Promise<void>;
  lookup(hash: string): Promise<TxOutcome>;
  latestLedger(): Promise<number>;
  sacDeployed(sacContractId: string): Promise<boolean>;
}
export interface Ports { classic: ClassicPort; soroban: SorobanPort }

export interface NetworkConfig { rpcUrl: string; horizonUrl: string; friendbotUrl: string }

export function createPorts(cfg: NetworkConfig): Ports {
  const horizon = new Horizon.Server(cfg.horizonUrl);
  const server = new rpc.Server(cfg.rpcUrl);
  const is404 = (e: unknown) => (e as { response?: { status?: number } })?.response?.status === 404 || (e as { status?: number })?.status === 404;

  const classic: ClassicPort = {
    async loadAccount(id) { const a = await horizon.loadAccount(id); return new Account(a.accountId(), a.sequenceNumber()); },
    async balances(id, asset) {
      try {
        const a = await horizon.loadAccount(id);
        const native = a.balances.find((b) => b.asset_type === "native");
        const line = a.balances.find((b) => "asset_code" in b && b.asset_code === asset.code && "asset_issuer" in b && b.asset_issuer === asset.issuer);
        return { native: native?.balance ?? "0", asset: line?.balance ?? "0", hasTrustline: !!line };
      } catch (e) { if (is404(e)) return null; throw e; }
    },
    async submit(txXdr) {
      const tx = TransactionBuilder.fromXDR(txXdr, TESTNET_PASSPHRASE);
      await horizon.submitTransaction(tx);
    },
    async lookup(hash) {
      try { const t = await horizon.transactions().transaction(hash).call(); return t.successful ? "SUCCESS" : "FAILED"; }
      catch (e) { if (is404(e)) return "NOT_FOUND"; throw e; }
    },
    async friendbot(id) {
      const r = await fetch(`${cfg.friendbotUrl}?addr=${encodeURIComponent(id)}`);
      if (!r.ok && r.status !== 400) throw new Error(`Friendbot HTTP ${r.status}`); // 400 = already funded
    },
  };

  const soroban: SorobanPort = {
    getAccount: (id) => server.getAccount(id),
    prepare: (tx) => server.prepareTransaction(tx),
    async submit(txXdr) {
      const tx = TransactionBuilder.fromXDR(txXdr, TESTNET_PASSPHRASE);
      const r = await server.sendTransaction(tx);
      if (r.status === "ERROR") throw new Error("Soroban RPC rejected the transaction");
      if (r.status === "TRY_AGAIN_LATER") throw new Error("Soroban RPC busy; retry");
    },
    async lookup(hash) {
      const r = await server.getTransaction(hash);
      return r.status === "SUCCESS" ? "SUCCESS" : r.status === "FAILED" ? "FAILED" : "NOT_FOUND";
    },
    async latestLedger() { return (await server.getLatestLedger()).sequence; },
    async sacDeployed(id) {
      const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
        contract: new Address(id).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent,
      }));
      return (await server.getLedgerEntries(key)).entries.length > 0;
    },
  };
  return { classic, soroban };
}

/** Deploys the Stellar Asset Contract for a classic asset if missing. Signed by `payer` (any funded G key). */
export async function ensureSacDeployed(ports: Ports, payer: Keypair, asset: Asset): Promise<{ contractId: string; deployedNow: boolean; hash?: string }> {
  const contractId = asset.contractId(TESTNET_PASSPHRASE);
  if (await ports.soroban.sacDeployed(contractId)) return { contractId, deployedNow: false };
  const acct = await ports.soroban.getAccount(payer.publicKey());
  const tx = new TransactionBuilder(acct, { fee: BASE_FEE, networkPassphrase: TESTNET_PASSPHRASE })
    .addOperation(Operation.createStellarAssetContract({ asset })).setTimeout(120).build();
  const prepared = await ports.soroban.prepare(tx);
  prepared.sign(payer);
  await ports.soroban.submit(prepared.toXDR());
  return { contractId, deployedNow: true, hash: Buffer.from(prepared.hash()).toString("hex") };
}

/** Reads a SAC token balance (7-decimals string) via simulation. Works for G and C holders. */
export async function sacBalance(server: rpc.Server, sacContractId: string, holder: string): Promise<string> {
  const { scValToNative } = await import("@stellar/stellar-sdk");
  const { fromStroops } = await import("../../domain/amounts");
  const source = new Account(Keypair.random().publicKey(), "0");
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: TESTNET_PASSPHRASE })
    .addOperation(Operation.invokeContractFunction({ contract: sacContractId, function: "balance", args: [new Address(holder).toScVal()] }))
    .setTimeout(30).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim) || !sim.result) throw new Error("Could not read balance (is the asset contract deployed?)");
  return fromStroops(BigInt(scValToNative(sim.result.retval) as bigint));
}
