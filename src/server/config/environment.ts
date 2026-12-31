import { z } from "zod";
import { TESTNET_PASSPHRASE } from "../../shared/constants";
import { GangwayError } from "../../domain/errors/errors";

/** Hosts we will never talk to, even if someone sets them in the environment. */
const MAINNET_HOST_FRAGMENTS = ["mainnet", "horizon.stellar.org", "soroban-rpc.stellar.org", "stellar.expert/explorer/public"];

const testnetUrl = z.url({ protocol: /^https?$/ }).refine((u) => {
  const url = new URL(u);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (!local && url.protocol !== "https:") return false;
  return !MAINNET_HOST_FRAGMENTS.some((f) => u.includes(f));
}, "must be https and must not point at mainnet");

const csv = z.string().transform((s) => s.split(",").map((x) => x.trim()).filter(Boolean));

export const EnvSchema = z.object({
  APP_URL: z.url(),
  APP_ENV: z.enum(["development", "test", "production"]).default("development"),
  STELLAR_NETWORK: z.literal("testnet"),
  STELLAR_NETWORK_PASSPHRASE: z.literal(TESTNET_PASSPHRASE),
  STELLAR_SOROBAN_RPC_URL: testnetUrl,
  STELLAR_HORIZON_URL: testnetUrl,
  STELLAR_EXPLORER_BASE_URL: testnetUrl.refine((u) => u.includes("testnet"), "explorer must be the testnet explorer"),
  FRIENDBOT_URL: testnetUrl,
  ANCHOR_ALLOWLIST: csv.refine((a) => a.length > 0, "at least one anchor id required"),
  /** HMAC key for operation state tokens. A server-side integrity key, NOT a Stellar key. */
  OPERATION_TOKEN_SECRET: z.string().min(32, "use `openssl rand -hex 32`"),
  OPERATION_TTL_SECONDS: z.coerce.number().int().min(300).max(7 * 86400).default(24 * 3600),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(60),
  MAX_BODY_BYTES: z.coerce.number().int().min(1024).max(1_000_000).default(64 * 1024),
  /** Max withdrawal amount Gangway will request (testnet safety bound). */
  MAX_WITHDRAWAL_AMOUNT: z.string().default("1000"),
});
export type Env = z.infer<typeof EnvSchema>;

let cached: Env | undefined;
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  if (source === process.env && cached) return cached;
  const r = EnvSchema.safeParse(source);
  if (!r.success) {
    const fields = r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new GangwayError("CONFIG_ERROR", `Invalid environment: ${fields}`);
  }
  if (source === process.env) cached = r.data;
  return r.data;
}
export function resetEnvCacheForTests(): void { cached = undefined; }
