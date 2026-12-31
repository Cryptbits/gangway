import { Buffer } from "buffer";
import { Keypair } from "@stellar/stellar-sdk";

/**
 * Generates the relay keypair in the browser using the platform CSPRNG (WebCrypto).
 * The secret never leaves the client: it is only ever persisted via the encrypted vault.
 */
export function generateRelayKeypair(): Keypair {
  const raw = new Uint8Array(32);
  globalThis.crypto.getRandomValues(raw);
  return Keypair.fromRawEd25519Seed(Buffer.from(raw));
}
