/** Public (browser-visible) configuration. Contains no secrets by construction. */
export interface PublicConfig {
  apiBase: string;
  rpcUrl: string;
  horizonUrl: string;
  friendbotUrl: string;
  explorerBase: string;
  networkPassphrase: string;
  accountWasmHash: string;
  webauthnVerifier: string;
  nativeSac: string;
  anchorId: string;
  assetCode: string;
}

export function readPublicConfig(env: Record<string, string | undefined> = {
  NEXT_PUBLIC_API_BASE: process.env.NEXT_PUBLIC_API_BASE,
  NEXT_PUBLIC_STELLAR_SOROBAN_RPC_URL: process.env.NEXT_PUBLIC_STELLAR_SOROBAN_RPC_URL,
  NEXT_PUBLIC_STELLAR_HORIZON_URL: process.env.NEXT_PUBLIC_STELLAR_HORIZON_URL,
  NEXT_PUBLIC_FRIENDBOT_URL: process.env.NEXT_PUBLIC_FRIENDBOT_URL,
  NEXT_PUBLIC_STELLAR_EXPLORER_BASE_URL: process.env.NEXT_PUBLIC_STELLAR_EXPLORER_BASE_URL,
  NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE: process.env.NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE,
  NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH: process.env.NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH,
  NEXT_PUBLIC_WEBAUTHN_VERIFIER: process.env.NEXT_PUBLIC_WEBAUTHN_VERIFIER,
  NEXT_PUBLIC_NATIVE_SAC: process.env.NEXT_PUBLIC_NATIVE_SAC,
  NEXT_PUBLIC_ANCHOR_ID: process.env.NEXT_PUBLIC_ANCHOR_ID,
  NEXT_PUBLIC_ASSET_CODE: process.env.NEXT_PUBLIC_ASSET_CODE,
}): PublicConfig {
  const need = (k: string): string => { const v = env[k]; if (!v) throw new Error(`Missing ${k} (see .env.example)`); return v; };
  const cfg: PublicConfig = {
    apiBase: env.NEXT_PUBLIC_API_BASE ?? "",
    rpcUrl: need("NEXT_PUBLIC_STELLAR_SOROBAN_RPC_URL"), horizonUrl: need("NEXT_PUBLIC_STELLAR_HORIZON_URL"),
    friendbotUrl: need("NEXT_PUBLIC_FRIENDBOT_URL"), explorerBase: need("NEXT_PUBLIC_STELLAR_EXPLORER_BASE_URL"),
    networkPassphrase: need("NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE"),
    accountWasmHash: need("NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH"), webauthnVerifier: need("NEXT_PUBLIC_WEBAUTHN_VERIFIER"),
    nativeSac: need("NEXT_PUBLIC_NATIVE_SAC"),
    anchorId: need("NEXT_PUBLIC_ANCHOR_ID"), assetCode: need("NEXT_PUBLIC_ASSET_CODE"),
  };
  if (cfg.networkPassphrase !== "Test SDF Network ; September 2015") throw new Error("Gangway is testnet-only");
  if (/mainnet|horizon\.stellar\.org|explorer\/public/.test(`${cfg.rpcUrl} ${cfg.horizonUrl} ${cfg.explorerBase}`)) throw new Error("Gangway is testnet-only");
  return cfg;
}
export const explorerTx = (c: PublicConfig, hash: string) => `${c.explorerBase}/tx/${hash}`;
