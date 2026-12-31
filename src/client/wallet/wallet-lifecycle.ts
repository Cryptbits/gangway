import { z } from "zod";
import { StrKey } from "@stellar/stellar-sdk";
import { GangwayError } from "../../domain/errors/errors";

/**
 * Passkey smart-wallet lifecycle on top of smart-account-kit 0.11.x.
 *
 * Facts this module is built on (verified in the installed kit's source, not assumed):
 *  - `createWallet()` registers a passkey and derives a DETERMINISTIC contract address. The address is only a prediction
 *    until a deployment transaction succeeds.
 *  - With `autoSubmit: true` a failed deployment does NOT throw: it returns `submitResult: { success: false, error, hash? }`,
 *    leaves the credential stored as pending/failed, and does not connect. (The previous wrapper ignored this.)
 *  - The shared deployer can only deploy through a relayer; Gangway serves its own at /api/relayer.
 *  - A pending credential can be resumed without a new passkey prompt: `credentials.sync(id)` (adopts an already-landed
 *    deployment) or `credentials.deploy(id, { autoSubmit: true })`.
 *  - `connectWallet()` with no args silently restores a stored session; `{ prompt: true }` asks for a passkey.
 * A wallet is reported usable ONLY after the contract instance is observed on-chain.
 */

export type SubmitResultLike =
  | { success: true; hash: string; ledger?: number }
  | { success: false; error: { message: string; code?: string | number }; hash?: string };

export interface PendingCredentialLike { credentialId: string; contractId: string; deploymentStatus?: string; deploymentError?: string; deploymentTransactionHash?: string }

/** The subset of SmartAccountKit this module uses. The real kit satisfies it structurally (checked by tsc where it is passed). */
export interface WalletKitPort {
  readonly contractId: string | undefined;
  readonly credentialId: string | undefined;
  createWallet(appName: string, userName: string, options?: { autoSubmit?: boolean }): Promise<{ contractId: string; credentialId: string; submitResult?: SubmitResultLike }>;
  connectWallet(options?: { credentialId?: string; contractId?: string; prompt?: boolean; fresh?: boolean }): Promise<{ contractId: string; credentialId: string } | null>;
  credentials: {
    getPending(): Promise<PendingCredentialLike[]>;
    sync(credentialId: string): Promise<boolean>;
    deploy(credentialId: string, options?: { autoSubmit?: boolean }): Promise<{ contractId: string; submitResult?: SubmitResultLike }>;
  };
}

// ------------------------------------------------------------------------------------------ non-secret metadata
const MetaSchema = z.object({
  v: z.literal(1),
  contractId: z.string().refine((s) => StrKey.isValidContract(s)),
  credentialId: z.string().regex(/^[A-Za-z0-9_-]{8,512}$/),
  status: z.enum(["pending", "failed", "ready"]),
  deploymentTxHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  lastError: z.string().max(300).optional(),
  updatedAt: z.string(),
}).strict();
export type WalletMeta = z.infer<typeof MetaSchema>;

export interface KvLike { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
const META_KEY = "gangway.wallet.v1";

/** Holds only public identifiers (contract address, credential id, status). Never keys, signatures or session tokens. */
export class WalletMetaStore {
  constructor(private readonly kv: KvLike | undefined = typeof localStorage === "undefined" ? undefined : localStorage) {}
  read(): WalletMeta | undefined {
    try { const raw = this.kv?.getItem(META_KEY); if (!raw) return undefined; const p = MetaSchema.safeParse(JSON.parse(raw)); return p.success ? p.data : undefined; } catch { return undefined; }
  }
  write(m: Omit<WalletMeta, "v" | "updatedAt">): void {
    try { this.kv?.setItem(META_KEY, JSON.stringify({ ...m, v: 1, updatedAt: new Date().toISOString() })); } catch { /* storage may be unavailable (private mode); the kit keeps its own record */ }
  }
  clear(): void { try { this.kv?.removeItem(META_KEY); } catch { /* ignore */ } }
}

// ------------------------------------------------------------------------------------------ helpers
export interface LifecycleDeps {
  kit: WalletKitPort;
  /** Independent on-chain check: does a contract instance exist at this address? */
  contractExists: (contractId: string) => Promise<boolean>;
  meta?: WalletMetaStore;
  sleep?: (ms: number) => Promise<void>;
  /** How long to wait for a just-submitted deployment to become visible. */
  verifyAttempts?: number;
  verifyIntervalMs?: number;
}
export interface ReadyWallet { contractId: string; credentialId: string; deploymentTxHash?: string }

const sleepDefault = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const short = (s: string, n = 300) => s.replace(/[^\x20-\x7E]/g, "").slice(0, n);
/** Browsers report every network problem as the same opaque TypeError; say what it means. */
const reasonOf = (e: unknown) => { const m = short(String((e as Error)?.message ?? "")); return /failed to fetch|networkerror|load failed|network request failed/i.test(m) ? `Couldn't reach the Stellar network or relayer from this browser (${m})` : m; };
const isCancel = (e: unknown) => { const n = (e as { name?: string })?.name; return n === "NotAllowedError" || n === "AbortError" || /cancel|not allowed|timed out or was not allowed/i.test(String((e as Error)?.message)); };
const isNotOnChain = (e: unknown) => /not found on-chain|may not have been deployed/i.test(String((e as Error)?.message));

/** Polls until the contract instance is visible. Never "assumes" it. */
async function waitForContract(d: LifecycleDeps, contractId: string): Promise<boolean> {
  const sleep = d.sleep ?? sleepDefault; const attempts = d.verifyAttempts ?? 10; const every = d.verifyIntervalMs ?? 1500;
  for (let i = 0; i < attempts; i++) {
    try { if (await d.contractExists(contractId)) return true; } catch { /* RPC hiccup: keep trying */ }
    if (i < attempts - 1) await sleep(every);
  }
  return false;
}

function deploymentError(r: Extract<SubmitResultLike, { success: false }>, ids: { contractId: string; credentialId: string }): GangwayError {
  const reason = reasonOf(r.error);
  // A hash means the transaction may still land: that is "pending", and retrying is safe because resume checks the chain first.
  if (r.hash) return new GangwayError("WALLET_DEPLOYMENT_PENDING", "Your wallet's deployment was submitted but is not confirmed yet.", { ...ids, txHash: r.hash, reason, retryable: true });
  return new GangwayError("WALLET_DEPLOYMENT_FAILED", "Your passkey was created, but the wallet could not be deployed on the network.", { ...ids, reason, retryable: true });
}

/** After a deployment reported success: verify on-chain, make sure the kit is connected to it, persist, return. */
async function finish(d: LifecycleDeps, ids: { contractId: string; credentialId: string }, hash?: string, saveSession = false): Promise<ReadyWallet> {
  const meta = d.meta ?? new WalletMetaStore();
  if (!(await waitForContract(d, ids.contractId))) {
    meta.write({ ...ids, status: "pending", ...(hash ? { deploymentTxHash: hash } : {}), lastError: "Contract not visible on-chain yet" });
    throw new GangwayError("WALLET_DEPLOYMENT_PENDING", "The deployment transaction was accepted, but the wallet is not visible on the network yet.", { ...ids, ...(hash ? { txHash: hash } : {}), retryable: true });
  }
  // The kit verifies code identity and wallet provenance when it connects; that is the check we rely on, not our own.
  // `credentials.deploy()` connects in memory only; `connectWallet` is what stores the session used after a reload.
  if (saveSession || d.kit.contractId !== ids.contractId || d.kit.credentialId !== ids.credentialId) {
    try { await d.kit.connectWallet({ credentialId: ids.credentialId, contractId: ids.contractId }); }
    catch (e) {
      meta.write({ ...ids, status: "failed", lastError: short(String((e as Error)?.message)) });
      throw new GangwayError("WALLET_NOT_DEPLOYED", "The wallet exists on-chain but could not be verified as yours.", { ...ids, reason: short(String((e as Error)?.message)) });
    }
  }
  meta.write({ ...ids, status: "ready", ...(hash ? { deploymentTxHash: hash } : {}) });
  return { ...ids, ...(hash ? { deploymentTxHash: hash } : {}) };
}

// ------------------------------------------------------------------------------------------ public operations
/** Registers a passkey, deploys the wallet, waits for it on-chain, connects. Throws (never "succeeds") if any step fails. */
export async function createAndDeployWallet(d: LifecycleDeps, names: { appName: string; userName: string }): Promise<ReadyWallet> {
  const meta = d.meta ?? new WalletMetaStore();
  let r;
  try { r = await d.kit.createWallet(names.appName, names.userName, { autoSubmit: true }); }
  catch (e) {
    if (isCancel(e)) throw new GangwayError("WALLET_CANCELLED", "Passkey creation was cancelled.");
    const reason = reasonOf(e);
    // The kit can throw before OR after it has stored the new credential. Only claim "resumable" if it really did.
    const pending = (await d.kit.credentials.getPending().catch(() => []))[0];
    if (pending) {
      meta.write({ contractId: pending.contractId, credentialId: pending.credentialId, status: "failed", lastError: reason });
      throw new GangwayError("WALLET_DEPLOYMENT_FAILED", "Your passkey was created, but the wallet could not be deployed on the network.", { contractId: pending.contractId, credentialId: pending.credentialId, reason, retryable: true });
    }
    throw new GangwayError("WALLET_DEPLOYMENT_FAILED", "We couldn't finish creating your wallet and nothing was saved. It's safe to try again.", { reason, retryable: true, resumable: false });
  }
  const ids = { contractId: r.contractId, credentialId: r.credentialId };
  // Record the passkey immediately: if anything below fails the user can resume instead of losing the credential.
  meta.write({ ...ids, status: "pending" });

  if (!r.submitResult) { // cannot happen with autoSubmit:true; fail closed rather than guess
    throw new GangwayError("WALLET_DEPLOYMENT_PENDING", "Deployment was not submitted.", { ...ids, retryable: true });
  }
  if (!r.submitResult.success) {
    const err = deploymentError(r.submitResult, ids);
    meta.write({ ...ids, status: err.code === "WALLET_DEPLOYMENT_PENDING" ? "pending" : "failed", ...(r.submitResult.hash ? { deploymentTxHash: r.submitResult.hash } : {}), lastError: short(String(err.details?.reason ?? "")) });
    throw err;
  }
  return finish(d, ids, r.submitResult.hash);
}

/** Retries/adopts a deployment for an existing pending credential (no new passkey prompt). */
export async function resumeWalletDeployment(d: LifecycleDeps, credentialId: string): Promise<ReadyWallet> {
  const meta = d.meta ?? new WalletMetaStore();
  const pending = (await d.kit.credentials.getPending()).find((c) => c.credentialId === credentialId);
  const stored = meta.read();
  const contractId = pending?.contractId ?? (stored?.credentialId === credentialId ? stored.contractId : undefined);
  if (!contractId) throw new GangwayError("WALLET_NOT_DEPLOYED", "No pending wallet was found for that passkey on this device.");
  const ids = { contractId, credentialId };

  // 1) The earlier attempt may have landed after we gave up. Adopt it if the chain says so.
  const adopted = await d.kit.credentials.sync(credentialId).catch(() => false);
  if (adopted) return finish(d, ids, pending?.deploymentTransactionHash, true);
  // Already on-chain: deploying again could only fail. Connecting verifies that the wallet really belongs to this passkey.
  if (await d.contractExists(contractId).catch(() => false)) return finish(d, ids, pending?.deploymentTransactionHash, true);

  // 2) Otherwise submit the deployment again.
  let r;
  try { r = await d.kit.credentials.deploy(credentialId, { autoSubmit: true }); }
  catch (e) { meta.write({ ...ids, status: "failed", lastError: reasonOf(e) }); throw new GangwayError("WALLET_DEPLOYMENT_FAILED", "The wallet could not be deployed.", { ...ids, reason: reasonOf(e), retryable: true }); }
  if (!r.submitResult?.success) {
    const err = r.submitResult && !r.submitResult.success ? deploymentError(r.submitResult, ids) : new GangwayError("WALLET_DEPLOYMENT_PENDING", "Deployment was not submitted.", { ...ids, retryable: true });
    meta.write({ ...ids, status: err.code === "WALLET_DEPLOYMENT_PENDING" ? "pending" : "failed", lastError: short(String(err.details?.reason ?? "")) });
    throw err;
  }
  return finish(d, ids, r.submitResult.hash, true);
}

export type RestoreOutcome =
  | { phase: "ready"; wallet: ReadyWallet }
  | { phase: "pending_deployment"; credentialId: string; contractId: string; reason?: string }
  | { phase: "none" };

/** Page-load restore: silent session reconnect, else surface an unfinished deployment, else nothing. No passkey prompt. */
export async function restoreWallet(d: LifecycleDeps): Promise<RestoreOutcome> {
  const meta = d.meta ?? new WalletMetaStore();
  try {
    const c = await d.kit.connectWallet();
    if (c) {
      if (!(await d.contractExists(c.contractId))) { meta.write({ ...c, status: "pending", lastError: "Contract not visible on-chain" }); return { phase: "pending_deployment", ...c }; }
      meta.write({ ...c, status: "ready" });
      return { phase: "ready", wallet: { ...c } };
    }
  } catch (e) {
    if (!isNotOnChain(e)) throw e;
  }
  const pending = (await d.kit.credentials.getPending())[0];
  if (pending) return { phase: "pending_deployment", credentialId: pending.credentialId, contractId: pending.contractId, reason: pending.deploymentError };
  const m = meta.read();
  if (m && m.status !== "ready") return { phase: "pending_deployment", credentialId: m.credentialId, contractId: m.contractId, reason: m.lastError };
  return { phase: "none" };
}

/** User asked to sign in with an existing passkey. Distinguishes "no wallet", "cancelled" and "passkey exists but wallet isn't deployed". */
export async function connectExistingWallet(d: LifecycleDeps): Promise<ReadyWallet> {
  const meta = d.meta ?? new WalletMetaStore();
  let c;
  try { c = await d.kit.connectWallet({ prompt: true }); }
  catch (e) {
    if (isCancel(e)) throw new GangwayError("WALLET_CANCELLED", "Passkey sign-in was cancelled.");
    if (isNotOnChain(e)) {
      const pending = (await d.kit.credentials.getPending().catch(() => []))[0];
      throw new GangwayError("WALLET_NOT_DEPLOYED", "That passkey exists, but its wallet has not been deployed on the network.", { ...(pending ? { credentialId: pending.credentialId, contractId: pending.contractId } : {}), retryable: !!pending });
    }
    throw new GangwayError("UNAUTHENTICATED", "Could not connect that wallet.", { reason: short(String((e as Error)?.message)) });
  }
  if (!c) throw new GangwayError("WALLET_CANCELLED", "No wallet was connected.");
  if (!(await d.contractExists(c.contractId))) throw new GangwayError("WALLET_NOT_DEPLOYED", "Connected, but the wallet contract is not visible on the network.", { contractId: c.contractId, credentialId: c.credentialId, retryable: false });
  meta.write({ ...c, status: "ready" });
  return { contractId: c.contractId, credentialId: c.credentialId };
}
