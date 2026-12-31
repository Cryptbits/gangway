// The wallet-lifecycle logic against a fake kit that reproduces the REAL kit's observable behaviour (verified in
// node_modules/smart-account-kit/dist/kit/wallet-ops.js): failed deployments return {success:false} instead of throwing,
// credentials stay pending, connectWallet throws "not found on-chain" until the contract exists.
import { describe, it, expect } from "vitest";
import { StrKey } from "@stellar/stellar-sdk";
import { GangwayError } from "../../src/domain/errors/errors";
import {
  WalletMetaStore, connectExistingWallet, createAndDeployWallet, restoreWallet, resumeWalletDeployment,
  type KvLike, type PendingCredentialLike, type SubmitResultLike, type WalletKitPort,
} from "../../src/client/wallet/wallet-lifecycle";

const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 7));
const CRED = "GL3obfA8tqwB3E5tZwPpGA";
const HASH = "ab".repeat(32);

class MemKv implements KvLike { m = new Map<string, string>(); getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } removeItem(k: string) { this.m.delete(k); } }

function world(opts: { deployResults?: SubmitResultLike[]; landsOnChain?: boolean; session?: { contractId: string; credentialId: string }; syncReturns?: boolean } = {}) {
  const chain = new Set<string>(); const pending: PendingCredentialLike[] = [];
  const results = [...(opts.deployResults ?? [{ success: true, hash: HASH } as SubmitResultLike])];
  const land = opts.landsOnChain ?? true;
  let session = opts.session; let connected: { contractId?: string; credentialId?: string } = {}; const calls: string[] = [];
  const apply = (r: SubmitResultLike) => { if (r.success && land) chain.add(CONTRACT); };
  const kit: WalletKitPort = {
    get contractId() { return connected.contractId; }, get credentialId() { return connected.credentialId; },
    async createWallet() {
      calls.push("createWallet"); const r = results.shift()!; pending.push({ credentialId: CRED, contractId: CONTRACT, deploymentStatus: "pending" });
      apply(r); if (r.success) { pending.length = 0; connected = { contractId: CONTRACT, credentialId: CRED }; session = connected as never; }
      return { contractId: CONTRACT, credentialId: CRED, submitResult: r };
    },
    async connectWallet(o) {
      calls.push(`connectWallet:${JSON.stringify(o ?? {})}`);
      if (!o && !session) return null;
      if (o?.prompt && !session) { const e = new Error("The operation either timed out or was not allowed"); e.name = "NotAllowedError"; throw e; }
      if (!chain.has(CONTRACT) && (o?.contractId ?? session?.contractId ?? CONTRACT)) throw new Error(`Smart account contract not found on-chain for credential ${CRED}. The wallet may not have been deployed yet.`);
      connected = { contractId: CONTRACT, credentialId: CRED }; return { ...connected } as { contractId: string; credentialId: string };
    },
    credentials: {
      async getPending() { return [...pending]; },
      async sync() { calls.push("sync"); if (opts.syncReturns) { chain.add(CONTRACT); pending.length = 0; } return !!opts.syncReturns; },
      async deploy() { calls.push("deploy"); const r = results.shift()!; apply(r); if (r.success) pending.length = 0; return { contractId: CONTRACT, submitResult: r }; },
    },
  };
  return { kit, chain, pending, calls, kv: new MemKv() };
}
const deps = (w: ReturnType<typeof world>) => ({ kit: w.kit, contractExists: async (id: string) => w.chain.has(id), meta: new WalletMetaStore(w.kv), sleep: async () => undefined, verifyAttempts: 3 });
const fail = (hash?: string): SubmitResultLike => ({ success: false, error: { message: "Relayer submission failed: tx_bad_seq" }, ...(hash ? { hash } : {}) });

describe("createAndDeployWallet", () => {
  it("reports success only after deployment succeeded AND the contract is on-chain, and connects", async () => {
    const w = world(); const r = await createAndDeployWallet(deps(w), { appName: "Gangway", userName: "me" });
    expect(r).toEqual({ contractId: CONTRACT, credentialId: CRED, deploymentTxHash: HASH });
    expect(JSON.parse(w.kv.getItem("gangway.wallet.v1")!)).toMatchObject({ status: "ready", contractId: CONTRACT, deploymentTxHash: HASH });
  });

  it("REGRESSION: a deployment that fails without throwing is NOT reported as a created wallet", async () => {
    const w = world({ deployResults: [fail()] });
    const err = await createAndDeployWallet(deps(w), { appName: "Gangway", userName: "me" }).catch((e) => e);
    expect(err).toBeInstanceOf(GangwayError); expect(err.code).toBe("WALLET_DEPLOYMENT_FAILED");
    expect(err.details).toMatchObject({ contractId: CONTRACT, credentialId: CRED, retryable: true }); expect(err.details.reason).toContain("tx_bad_seq");
    expect(JSON.parse(w.kv.getItem("gangway.wallet.v1")!).status).toBe("failed");   // passkey is remembered so it can be resumed
  });

  it("a failure that carries a tx hash is 'pending' (it may still land), not 'failed'", async () => {
    const w = world({ deployResults: [fail(HASH)] });
    const err = await createAndDeployWallet(deps(w), { appName: "Gangway", userName: "me" }).catch((e) => e);
    expect(err.code).toBe("WALLET_DEPLOYMENT_PENDING"); expect(err.details.txHash).toBe(HASH);
    expect(JSON.parse(w.kv.getItem("gangway.wallet.v1")!).status).toBe("pending");
  });

  it("does not trust a success flag: if the contract never appears on-chain it stays pending", async () => {
    const w = world({ landsOnChain: false });
    const err = await createAndDeployWallet(deps(w), { appName: "Gangway", userName: "me" }).catch((e) => e);
    expect(err.code).toBe("WALLET_DEPLOYMENT_PENDING"); expect(err.message).toMatch(/not visible/);
  });

  it("user cancelling the passkey prompt is a clean cancellation and stores nothing", async () => {
    const w = world(); w.kit.createWallet = async () => { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }); };
    const err = await createAndDeployWallet(deps(w), { appName: "Gangway", userName: "me" }).catch((e) => e);
    expect(err.code).toBe("WALLET_CANCELLED"); expect(w.kv.getItem("gangway.wallet.v1")).toBeNull();
  });
});

describe("createWallet THROWS (seen in a real browser: first RPC call failed before anything was stored)", () => {
  const boom = () => Object.assign(new TypeError("Failed to fetch"), {});
  it("with nothing stored: says nothing was saved, offers NO resume, and translates the opaque browser error", async () => {
    const w = world(); w.kit.createWallet = async () => { throw boom(); };
    const err = await createAndDeployWallet(deps(w), { appName: "G", userName: "m" }).catch((e) => e);
    expect(err.code).toBe("WALLET_DEPLOYMENT_FAILED"); expect(err.message).toMatch(/nothing was saved/);
    expect(err.details.credentialId).toBeUndefined(); expect(err.details.resumable).toBe(false); expect(err.details.reason).toMatch(/Couldn't reach the Stellar network/);
    expect(w.kv.getItem("gangway.wallet.v1")).toBeNull();
  });
  it("with a pending credential the kit did store: resumable, and remembered", async () => {
    const w = world(); w.pending.push({ credentialId: CRED, contractId: CONTRACT, deploymentStatus: "pending" }); w.kit.createWallet = async () => { throw boom(); };
    const err = await createAndDeployWallet(deps(w), { appName: "G", userName: "m" }).catch((e) => e);
    expect(err.details).toMatchObject({ credentialId: CRED, contractId: CONTRACT, retryable: true });
    expect(JSON.parse(w.kv.getItem("gangway.wallet.v1")!)).toMatchObject({ status: "failed", credentialId: CRED });
  });
});

describe("resumeWalletDeployment", () => {
  it("REGRESSION: stores a session after a resumed deployment, so a page reload keeps the wallet", async () => {
    const w = world({ deployResults: [fail(), { success: true, hash: HASH }] });
    await createAndDeployWallet(deps(w), { appName: "Gangway", userName: "me" }).catch(() => undefined);
    const original = w.kit.credentials.deploy;
    w.kit.credentials.deploy = async (id, o) => { const r = await original(id, o); await w.kit.connectWallet({ credentialId: id, contractId: CONTRACT }); w.calls.length = 0; return r; };
    await resumeWalletDeployment(deps(w), CRED);
    expect(w.calls.some((c) => c.startsWith("connectWallet:"))).toBe(true);
  });
  it("does not redeploy a wallet that is already on-chain", async () => {
    const w = world({ deployResults: [fail(HASH)] });
    await createAndDeployWallet(deps(w), { appName: "Gangway", userName: "me" }).catch(() => undefined);
    w.chain.add(CONTRACT);
    await resumeWalletDeployment(deps(w), CRED);
    expect(w.calls).not.toContain("deploy");
  });
  it("adopts a deployment that landed after the first attempt gave up (no second deploy)", async () => {
    const w = world({ deployResults: [fail(HASH)], syncReturns: true });
    await createAndDeployWallet(deps(w), { appName: "G", userName: "m" }).catch(() => undefined);
    const r = await resumeWalletDeployment(deps(w), CRED);
    expect(r.contractId).toBe(CONTRACT); expect(w.calls).toContain("sync"); expect(w.calls).not.toContain("deploy");
  });
  it("re-submits when nothing landed, then verifies on-chain", async () => {
    const w = world({ deployResults: [fail(), { success: true, hash: HASH }] });
    await createAndDeployWallet(deps(w), { appName: "G", userName: "m" }).catch(() => undefined);
    const r = await resumeWalletDeployment(deps(w), CRED);
    expect(r).toMatchObject({ contractId: CONTRACT, deploymentTxHash: HASH }); expect(w.calls.filter((c) => c === "createWallet")).toHaveLength(1); // no new passkey
    expect(JSON.parse(w.kv.getItem("gangway.wallet.v1")!).status).toBe("ready");
  });
  it("a second failed attempt is reported as failed again, not swallowed", async () => {
    const w = world({ deployResults: [fail(), fail()] });
    await createAndDeployWallet(deps(w), { appName: "G", userName: "m" }).catch(() => undefined);
    expect((await resumeWalletDeployment(deps(w), CRED).catch((e) => e)).code).toBe("WALLET_DEPLOYMENT_FAILED");
  });
  it("refuses to resume a credential it has never seen", async () => {
    expect((await resumeWalletDeployment(deps(world()), "unknownCredential123").catch((e) => e)).code).toBe("WALLET_NOT_DEPLOYED");
  });
});

describe("restoreWallet (page reload)", () => {
  it("silently restores a deployed wallet without a passkey prompt", async () => {
    const w = world({ session: { contractId: CONTRACT, credentialId: CRED } }); w.chain.add(CONTRACT);
    const r = await restoreWallet(deps(w));
    expect(r).toMatchObject({ phase: "ready", wallet: { contractId: CONTRACT } }); expect(w.calls).toEqual(["connectWallet:{}"]);
  });
  it("after a failed deployment, a reload offers to finish it", async () => {
    const w = world({ deployResults: [fail()] });
    await createAndDeployWallet(deps(w), { appName: "G", userName: "m" }).catch(() => undefined);
    const r = await restoreWallet(deps(w));   // fresh page: same persisted kit+meta storage
    expect(r).toMatchObject({ phase: "pending_deployment", credentialId: CRED, contractId: CONTRACT });
  });
  it("a stored session whose contract is missing on-chain is 'pending', never 'ready'", async () => {
    const w = world({ session: { contractId: CONTRACT, credentialId: CRED } });
    w.pending.push({ credentialId: CRED, contractId: CONTRACT });
    expect((await restoreWallet(deps(w))).phase).toBe("pending_deployment");
  });
  it("nothing stored -> none", async () => expect(await restoreWallet(deps(world()))).toEqual({ phase: "none" }));
});

describe("connectExistingWallet", () => {
  it("THE ORIGINAL BUG: passkey exists but contract is not deployed -> explicit WALLET_NOT_DEPLOYED with a resume path", async () => {
    const w = world({ deployResults: [fail()] });
    await createAndDeployWallet(deps(w), { appName: "G", userName: "m" }).catch(() => undefined);
    (w.kit as { connectWallet: unknown }).connectWallet = async () => { throw new Error(`Smart account contract not found on-chain for credential ${CRED}. The wallet may not have been deployed yet.`); };
    const err = await connectExistingWallet(deps(w)).catch((e) => e);
    expect(err.code).toBe("WALLET_NOT_DEPLOYED"); expect(err.details).toMatchObject({ credentialId: CRED, contractId: CONTRACT, retryable: true });
  });
  it("cancelled prompt", async () => expect((await connectExistingWallet(deps(world())).catch((e) => e)).code).toBe("WALLET_CANCELLED"));
  it("connects a deployed wallet and records it", async () => {
    const w = world({ session: { contractId: CONTRACT, credentialId: CRED } }); w.chain.add(CONTRACT);
    expect(await connectExistingWallet(deps(w))).toEqual({ contractId: CONTRACT, credentialId: CRED });
  });
});

describe("WalletMetaStore", () => {
  it("stores only public identifiers and rejects tampered/invalid records", () => {
    const kv = new MemKv(); const s = new WalletMetaStore(kv); s.write({ contractId: CONTRACT, credentialId: CRED, status: "ready" });
    expect(Object.keys(JSON.parse(kv.getItem("gangway.wallet.v1")!)).sort()).toEqual(["contractId", "credentialId", "status", "updatedAt", "v"]);
    kv.setItem("gangway.wallet.v1", JSON.stringify({ v: 1, contractId: "nope", credentialId: CRED, status: "ready", updatedAt: "x" })); expect(s.read()).toBeUndefined();
    kv.setItem("gangway.wallet.v1", "{broken"); expect(s.read()).toBeUndefined();
  });
});
