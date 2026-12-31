// FIXTURE WORLD: an in-memory fake anchor + fake Horizon behind a fake fetch. NOT real network evidence.
import { Keypair } from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "../../src/shared/constants";
import { defaultDeps, type Deps } from "../../src/server/withdrawals/context";
import { clearCapabilityCache } from "../../src/server/anchors/capability-cache";
import { CLIENT_C, WEB_AUTH_CONTRACT, makeChallenge } from "./sep45";

export const serverKey = Keypair.random();
export const issuer = Keypair.random().publicKey();
export const anchorDest = Keypair.random().publicKey();
export const relayKp = Keypair.random();
export const WALLET = CLIENT_C;
export const NOW = new Date("2026-12-22T12:00:00Z");

export const envSource = (over: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  APP_URL: "http://localhost:3000", APP_ENV: "test", STELLAR_NETWORK: "testnet", STELLAR_NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
  STELLAR_SOROBAN_RPC_URL: "https://soroban-testnet.stellar.org", STELLAR_HORIZON_URL: "https://horizon-testnet.stellar.org",
  STELLAR_EXPLORER_BASE_URL: "https://stellar.expert/explorer/testnet", FRIENDBOT_URL: "https://friendbot.stellar.org",
  ANCHOR_ALLOWLIST: "fx-anchor", ANCHOR_FX_ANCHOR_DOMAIN: "anchor.example", ANCHOR_FX_ANCHOR_ASSETS: `SRT:${issuer}`,
  OPERATION_TOKEN_SECRET: "a".repeat(64), MAX_WITHDRAWAL_AMOUNT: "1000", ...over,
}) as unknown as NodeJS.ProcessEnv;

export const jwtFor = (sub: string, exp = Math.floor(NOW.getTime() / 1000) + 600) =>
  `${Buffer.from('{"alg":"HS256"}').toString("base64url")}.${Buffer.from(JSON.stringify({ sub, exp })).toString("base64url")}.c2ln`;

export interface World {
  deps: Deps;
  anchorCalls: { method: string; url: string; body?: string }[];
  anchorTx: Record<string, unknown>;
  anchorInfoEnabled: boolean;
  horizonTx: Map<string, { tx: Record<string, unknown>; ops: Record<string, unknown>[] }>;
  accounts: Map<string, { native: string; asset: string; trustline: boolean }>;
}

export function makeWorld(envOver: Record<string, string> = {}): World {
  clearCapabilityCache();
  const w: World = {
    deps: undefined as unknown as Deps, anchorCalls: [], anchorInfoEnabled: true, horizonTx: new Map(), accounts: new Map(),
    anchorTx: { id: "anchor-tx-1", kind: "withdrawal", status: "incomplete" },
  };
  const toml = `
NETWORK_PASSPHRASE = "${TESTNET_PASSPHRASE}"
SIGNING_KEY = "${serverKey.publicKey()}"
TRANSFER_SERVER_SEP0024 = "https://anchor.example/sep24"
WEB_AUTH_FOR_CONTRACTS_ENDPOINT = "https://anchor.example/sep45/auth"
WEB_AUTH_CONTRACT_ID = "${WEB_AUTH_CONTRACT}"
[DOCUMENTATION]
ORG_NAME = "Fixture Anchor"
[[CURRENCIES]]
code = "SRT"
issuer = "${issuer}"
`;
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  const fetchImpl = (async (input: URL | string, init?: RequestInit) => {
    const u = new URL(String(input));
    if (u.host === "anchor.example") {
      w.anchorCalls.push({ method: init?.method ?? "GET", url: u.toString(), body: init?.body instanceof FormData ? JSON.stringify(Object.fromEntries(init.body.entries())) : undefined });
      if (u.pathname === "/.well-known/stellar.toml") return new Response(toml);
      if (u.pathname === "/sep45/auth" && (init?.method ?? "GET") === "GET") {
        const account = u.searchParams.get("account") ?? "";
        return json({ authorization_entries: (await makeChallenge({ server: serverKey, client: account })).b64, network_passphrase: TESTNET_PASSPHRASE });
      }
      if (u.pathname === "/sep24/info") return json({ withdraw: { SRT: { enabled: w.anchorInfoEnabled, min_amount: 1, max_amount: 500 } } });
      if (u.pathname === "/sep24/transactions/withdraw/interactive") return json({ type: "interactive_customer_info_needed", url: "https://anchor.example/sep24/interactive?id=anchor-tx-1", id: "anchor-tx-1" });
      if (u.pathname === "/sep24/transaction") return json({ transaction: w.anchorTx });
      return json({ error: "nope" }, 404);
    }
    if (u.host === "horizon-testnet.stellar.org") {
      let m = /^\/transactions\/([a-f0-9]{64})\/operations$/.exec(u.pathname);
      if (m) { const t = w.horizonTx.get(m[1]!); return t ? json({ _embedded: { records: t.ops } }) : json({}, 404); }
      m = /^\/transactions\/([a-f0-9]{64})$/.exec(u.pathname);
      if (m) { const t = w.horizonTx.get(m[1]!); return t ? json(t.tx) : json({}, 404); }
      m = /^\/accounts\/(G[A-Z2-7]{55})$/.exec(u.pathname);
      if (m) {
        const a = w.accounts.get(m[1]!); if (!a) return json({}, 404);
        const balances: unknown[] = [{ asset_type: "native", balance: a.native }];
        if (a.trustline) balances.push({ asset_type: "credit_alphanum4", asset_code: "SRT", asset_issuer: issuer, balance: a.asset });
        return json({ id: m[1], balances });
      }
    }
    throw new Error(`unexpected fetch in fixture world: ${u}`);
  }) as typeof fetch;
  w.deps = defaultDeps({ source: envSource(envOver), fetchImpl, now: () => NOW });
  return w;
}

export const hex = (c: string) => c.repeat(64);
export function paymentTx(over: { memo?: string; memoType?: string; amount?: string; dest?: string; ok?: boolean; at?: string } = {}) {
  return {
    tx: { hash: "", successful: over.ok ?? true, source_account: relayKp.publicKey(), memo_type: over.memoType ?? "id", memo: over.memo ?? "424242", ledger: 10, created_at: over.at ?? NOW.toISOString(), operation_count: 1 },
    ops: [{ type: "payment", source_account: relayKp.publicKey(), from: relayKp.publicKey(), to: over.dest ?? anchorDest, asset_type: "credit_alphanum4", asset_code: "SRT", asset_issuer: issuer, amount: over.amount ?? "25.0000000" }],
  };
}
