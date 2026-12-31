import { describe, it, expect } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { Keypair } from "@stellar/stellar-sdk";
import { decryptRelaySecret, encryptRelaySecret, generateRecoveryCode, VaultError } from "../../src/client/relay/relay-vault";
import { generateRelayKeypair } from "../../src/client/relay/relay-key";
import { IndexedDbStore, MemoryStore, OperationStore, type OperationRecord } from "../../src/client/storage/operation-store";

const PASS = "correct horse battery staple";
const ITER = 100_000; // reduced only for test speed; production default is 600,000

describe("relay key + vault", () => {
  it("generates distinct valid keypairs", () => {
    const a = generateRelayKeypair(), b = generateRelayKeypair();
    expect(a.publicKey()).not.toBe(b.publicKey()); expect(a.publicKey()).toMatch(/^G[A-Z2-7]{55}$/);
  });
  it("round-trips and never stores the secret in plaintext", async () => {
    const kp = generateRelayKeypair();
    const blob = await encryptRelaySecret({ secret: kp.secret(), passphrase: PASS, operationId: "op1", iterations: ITER });
    expect(JSON.stringify(blob)).not.toContain(kp.secret());
    expect(blob.relay).toBe(kp.publicKey());
    expect(await decryptRelaySecret(blob, PASS)).toBe(kp.secret());
  });
  it("uses a fresh salt and iv each time", async () => {
    const s = Keypair.random().secret();
    const a = await encryptRelaySecret({ secret: s, passphrase: PASS, operationId: "o", iterations: ITER });
    const b = await encryptRelaySecret({ secret: s, passphrase: PASS, operationId: "o", iterations: ITER });
    expect(a.iv).not.toBe(b.iv); expect(a.kdf.salt).not.toBe(b.kdf.salt); expect(a.ct).not.toBe(b.ct);
  });
  it("rejects the wrong recovery secret", async () => {
    const blob = await encryptRelaySecret({ secret: Keypair.random().secret(), passphrase: PASS, operationId: "o", iterations: ITER });
    await expect(decryptRelaySecret(blob, "wrong wrong wrong wrong")).rejects.toMatchObject({ code: "WRONG_PASSPHRASE_OR_CORRUPT" });
  });
  it("detects ciphertext, iv, and binding tampering", async () => {
    const blob = await encryptRelaySecret({ secret: Keypair.random().secret(), passphrase: PASS, operationId: "o", iterations: ITER });
    const flip = (s: string) => { const b = Buffer.from(s, "base64"); b[0] = b[0]! ^ 1; return b.toString("base64"); };
    await expect(decryptRelaySecret({ ...blob, ct: flip(blob.ct) }, PASS)).rejects.toBeInstanceOf(VaultError);
    await expect(decryptRelaySecret({ ...blob, iv: flip(blob.iv) }, PASS)).rejects.toBeInstanceOf(VaultError);
    await expect(decryptRelaySecret({ ...blob, operationId: "other" }, PASS)).rejects.toBeInstanceOf(VaultError);
    await expect(decryptRelaySecret({ ...blob, relay: Keypair.random().publicKey() }, PASS)).rejects.toBeInstanceOf(VaultError);
  });
  it("refuses weak passphrases and weak KDF parameters", async () => {
    const secret = Keypair.random().secret();
    await expect(encryptRelaySecret({ secret, passphrase: "short", operationId: "o" })).rejects.toMatchObject({ code: "WEAK_PASSPHRASE" });
    const blob = await encryptRelaySecret({ secret, passphrase: PASS, operationId: "o", iterations: ITER });
    await expect(decryptRelaySecret({ ...blob, kdf: { ...blob.kdf, iterations: 1 } }, PASS)).rejects.toMatchObject({ code: "MALFORMED" });
    await expect(decryptRelaySecret({ nope: true }, PASS)).rejects.toMatchObject({ code: "MALFORMED" });
  });
  it("recovery codes are 160-bit, formatted and unique", () => {
    const c = generateRecoveryCode();
    expect(c).toMatch(/^([A-Z2-7]{4}-){7}[A-Z2-7]{4}$/); expect(generateRecoveryCode()).not.toBe(c);
  });
});

const rec = (id: string): OperationRecord => ({ id, anchorId: "a", wallet: "C", relay: "G", assetCode: "SRT", operationToken: "t", state: "DRAFT", timeline: [], updatedAt: "" });
describe.each([["memory", () => new MemoryStore()], ["indexeddb (fake-indexeddb)", () => new IndexedDbStore("t" + Math.random(), new IDBFactory())]])("operation store: %s", (_n, mk) => {
  it("persists operations, timeline and vaults across store instances' reads", async () => {
    const s = new OperationStore(mk());
    await s.saveOperation(rec("op1")); await s.addTimeline("op1", { event: "created", txHash: "ab" });
    expect((await s.getOperation("op1"))!.timeline[0]).toMatchObject({ event: "created", txHash: "ab" });
    const blob = await encryptRelaySecret({ secret: Keypair.random().secret(), passphrase: PASS, operationId: "op1", iterations: ITER });
    await s.saveVault("op1", blob);
    expect((await s.getVault("op1"))!.ct).toBe(blob.ct);
    expect((await s.listOperations()).map((o) => o.id)).toEqual(["op1"]);
    await s.deleteVault("op1"); expect(await s.getVault("op1")).toBeUndefined();
  });
});
