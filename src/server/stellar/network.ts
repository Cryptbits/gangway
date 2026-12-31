import { z } from "zod";
import { StrKey } from "@stellar/stellar-sdk";
import { GangwayError } from "../../domain/errors/errors";
import { allowlistedFetch } from "../security/allowlisted-fetch";
import type { AssetRef } from "../config/anchors";
import type { HorizonInvokeOp, HorizonTx } from "./transaction-verifier";
import { loadEnv } from "../config/environment";

const HorizonTxSchema = z.object({
  hash: z.string(), successful: z.boolean(), source_account: z.string(), memo_type: z.string(), memo: z.string().optional(),
  ledger: z.number(), created_at: z.string(), operation_count: z.number(),
}).loose();
const HorizonOpsSchema = z.object({ _embedded: z.object({ records: z.array(z.record(z.string(), z.unknown())) }) }).loose();
const BalanceSchema = z.object({ asset_type: z.string(), asset_code: z.string().optional(), asset_issuer: z.string().optional(), balance: z.string() }).loose();
const HorizonAccountSchema = z.object({ id: z.string(), balances: z.array(BalanceSchema) }).loose();

export interface RelayFacts {
  exists: boolean;
  nativeBalance: string;
  hasTrustline: boolean;
  assetBalance: string;
}

/** Read-only Horizon access, restricted to the configured testnet origin. */
export class HorizonReader {
  private readonly origin: string;
  constructor(private readonly baseUrl: string, private readonly fetchImpl?: typeof fetch) {
    this.origin = new URL(baseUrl).origin;
  }
  static fromEnv(fetchImpl?: typeof fetch): HorizonReader { return new HorizonReader(loadEnv().STELLAR_HORIZON_URL, fetchImpl); }

  private async getJson(path: string): Promise<{ status: number; json: unknown }> {
    try {
      const r = await allowlistedFetch(new URL(path, this.baseUrl.endsWith("/") ? this.baseUrl : this.baseUrl + "/").toString(), {
        allowedOrigins: [this.origin], fetchImpl: this.fetchImpl, init: { headers: { accept: "application/json" } },
      });
      return { status: r.status, json: r.text ? JSON.parse(r.text) : undefined };
    } catch {
      throw new GangwayError("NETWORK_UNREACHABLE", "Could not reach the Stellar network");
    }
  }

  async getTransaction(hash: string): Promise<{ tx: HorizonTx; ops: HorizonInvokeOp[] }> {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new GangwayError("BAD_REQUEST", "Invalid transaction hash");
    const t = await this.getJson(`transactions/${hash}`);
    if (t.status === 404) throw new GangwayError("TX_NOT_FOUND", "Transaction not found on the configured network (yet)");
    const tx = HorizonTxSchema.safeParse(t.json);
    if (t.status !== 200 || !tx.success) throw new GangwayError("NETWORK_UNREACHABLE", "Unexpected response from the Stellar network");
    const o = await this.getJson(`transactions/${hash}/operations?limit=200&order=asc`);
    const ops = HorizonOpsSchema.safeParse(o.json);
    if (o.status !== 200 || !ops.success) throw new GangwayError("NETWORK_UNREACHABLE", "Unexpected response from the Stellar network");
    return { tx: tx.data as HorizonTx, ops: ops.data._embedded.records as unknown as HorizonInvokeOp[] };
  }

  async inspectAccount(account: string, asset: AssetRef): Promise<RelayFacts> {
    if (!StrKey.isValidEd25519PublicKey(account)) throw new GangwayError("BAD_REQUEST", "Invalid account");
    const r = await this.getJson(`accounts/${account}`);
    if (r.status === 404) return { exists: false, nativeBalance: "0", hasTrustline: false, assetBalance: "0" };
    const a = HorizonAccountSchema.safeParse(r.json);
    if (r.status !== 200 || !a.success) throw new GangwayError("NETWORK_UNREACHABLE", "Unexpected response from the Stellar network");
    const native = a.data.balances.find((b) => b.asset_type === "native");
    const line = a.data.balances.find((b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer);
    return { exists: true, nativeBalance: native?.balance ?? "0", hasTrustline: !!line, assetBalance: line?.balance ?? "0" };
  }
}
