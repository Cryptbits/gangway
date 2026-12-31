import { Keypair } from "@stellar/stellar-sdk";
import { GangwayError } from "../../domain/errors/errors";
import { loadEnv } from "../config/environment";

let ephemeral: Keypair | undefined;
/** TESTNET fee payer. Locally an unset secret gets a throwaway Friendbot-funded key; production must configure one. */
export function feePayer(source: Record<string, string | undefined> = process.env): Keypair {
  const secret = source.RELAY_FEE_PAYER_SECRET?.trim();
  if (secret) {
    try { return Keypair.fromSecret(secret); }
    catch { throw new GangwayError("CONFIG_ERROR", "RELAY_FEE_PAYER_SECRET is not a valid Stellar secret key"); }
  }
  if (loadEnv().APP_ENV === "production") throw new GangwayError("CONFIG_ERROR", "RELAY_FEE_PAYER_SECRET is not configured");
  return (ephemeral ??= Keypair.random());
}
