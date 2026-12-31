import { Buffer } from "buffer";
import { Keypair } from "@stellar/stellar-sdk";

/**
 * Encrypted relay key vault.
 *  - Cipher: AES-256-GCM (authenticated). A fresh random 96-bit IV per encryption.
 *  - KDF: PBKDF2-HMAC-SHA256, 600,000 iterations (OWASP 2023 guidance for PBKDF2-SHA256), 128-bit random salt.
 *    Chosen because it is natively available in WebCrypto with no extra dependency. It is weaker against GPUs
 *    than a memory-hard KDF; that is why the generated recovery code carries 160 bits of entropy.
 *  - The relay public key and operation id are bound as GCM additional data, so a ciphertext cannot be
 *    swapped between operations.
 * JavaScript strings cannot be reliably zeroed; keep decrypted secrets in scope as briefly as possible.
 */
export const KDF_ITERATIONS = 600_000;
const MIN_ITERATIONS = 100_000;
const MIN_PASSPHRASE_LENGTH = 12;

export interface VaultBlob {
  v: 1;
  kdf: { name: "PBKDF2-SHA256"; iterations: number; salt: string };
  cipher: "AES-256-GCM";
  iv: string;
  ct: string;
  relay: string;
  operationId: string;
}

export class VaultError extends Error {
  constructor(readonly code: "WEAK_PASSPHRASE" | "WRONG_PASSPHRASE_OR_CORRUPT" | "MALFORMED" | "KEY_MISMATCH", message: string) { super(message); }
}

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
const aad = (relay: string, operationId: string, v: number) => new TextEncoder().encode(JSON.stringify({ v, relay, operationId }));
const subtle = () => globalThis.crypto.subtle;

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await subtle().importKey("raw", new TextEncoder().encode(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return subtle().deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** 160-bit random recovery code, displayed once, grouped for transcription. The user must store it offline. */
export function generateRecoveryCode(): string {
  const bytes = new Uint8Array(20);
  globalThis.crypto.getRandomValues(bytes);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0, out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return out.match(/.{1,4}/g)!.join("-");
}

export async function encryptRelaySecret(p: { secret: string; passphrase: string; operationId: string; iterations?: number }): Promise<VaultBlob> {
  if (p.passphrase.length < MIN_PASSPHRASE_LENGTH) throw new VaultError("WEAK_PASSPHRASE", `Recovery secret must be at least ${MIN_PASSPHRASE_LENGTH} characters`);
  const relay = Keypair.fromSecret(p.secret).publicKey();
  const iterations = p.iterations ?? KDF_ITERATIONS;
  if (iterations < MIN_ITERATIONS) throw new VaultError("MALFORMED", "KDF iterations too low");
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(p.passphrase, salt, iterations);
  const ct = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv, additionalData: aad(relay, p.operationId, 1) }, key, new TextEncoder().encode(p.secret)));
  return { v: 1, kdf: { name: "PBKDF2-SHA256", iterations, salt: b64(salt) }, cipher: "AES-256-GCM", iv: b64(iv), ct: b64(ct), relay, operationId: p.operationId };
}

export function validateVaultBlob(x: unknown): VaultBlob {
  const b = x as Partial<VaultBlob> | null;
  const ok = !!b && b.v === 1 && b.cipher === "AES-256-GCM" && b.kdf?.name === "PBKDF2-SHA256" && typeof b.kdf.iterations === "number" &&
    typeof b.kdf.salt === "string" && typeof b.iv === "string" && typeof b.ct === "string" && typeof b.relay === "string" && typeof b.operationId === "string";
  if (!ok) throw new VaultError("MALFORMED", "Not a Gangway recovery file");
  if (b!.kdf!.iterations < MIN_ITERATIONS || b!.kdf!.iterations > 10_000_000) throw new VaultError("MALFORMED", "Unsupported KDF parameters");
  return b as VaultBlob;
}

/** Returns the relay secret key. Any failure (wrong secret, tampering) is reported identically. */
export async function decryptRelaySecret(blobIn: unknown, passphrase: string): Promise<string> {
  const blob = validateVaultBlob(blobIn);
  let secret: string;
  try {
    const key = await deriveKey(passphrase, unb64(blob.kdf.salt), blob.kdf.iterations);
    const pt = await subtle().decrypt({ name: "AES-GCM", iv: unb64(blob.iv) as BufferSource, additionalData: aad(blob.relay, blob.operationId, blob.v) }, key, unb64(blob.ct) as BufferSource);
    secret = new TextDecoder().decode(pt);
  } catch {
    throw new VaultError("WRONG_PASSPHRASE_OR_CORRUPT", "Wrong recovery secret, or the vault has been altered");
  }
  if (Keypair.fromSecret(secret).publicKey() !== blob.relay) throw new VaultError("KEY_MISMATCH", "Vault contents do not match the relay address");
  return secret;
}
