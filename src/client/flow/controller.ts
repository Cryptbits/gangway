import { Asset, Keypair, rpc } from "@stellar/stellar-sdk";
import type { SmartAccountKit } from "smart-account-kit";
import { toStroopsStrict } from "../../domain/amounts";
import { TERMINAL, type WithdrawalState } from "../../domain/state-machine/withdrawal-state";
import type { AnchorCapabilities } from "../../server/anchors/capability-discovery";
import type { OperationView } from "../../server/withdrawals/withdrawal-service";
import { GangwayApi } from "../api/gangway-api";
import { readPublicConfig, type PublicConfig } from "../config";
import { generateRelayKeypair } from "../relay/relay-key";
import { instructionsDigest, payAnchor, prepareRelayAccount } from "../relay/relay-payment";
import { decryptRelaySecret, encryptRelaySecret, generateRecoveryCode, validateVaultBlob } from "../relay/relay-vault";
import { sweepToWallet } from "../relay/rescue-sweep";
import { getTestFunds } from "../stellar/test-funds";
import { createPorts, ensureSacDeployed, sacBalance, type Ports } from "../stellar/ports";
import { IndexedDbStore, OperationStore, type OperationRecord, type TimelineEntry } from "../storage/operation-store";
import { authenticateSep45, connectPasskeyWallet, createKit, createPasskeyWallet, lifecycleDeps, restorePasskeyWallet, resumePasskeyWallet, transferToRelay } from "../wallet/smart-account";
import { describeError, type UiError } from "./errors";

export interface WithdrawalView {
  op: OperationView;
  amount: string;
  relay: string;
  /** Shown exactly once, until the user confirms they saved it. */
  recoveryCode?: string;
  recoveryAcked: boolean;
  interactiveUrl?: string;
  /** What the controller is doing right now (a passkey prompt, a network wait...). */
  busy?: string;
  error?: UiError;
  timeline: TimelineEntry[];
  relayBalance?: string;
  needsReauth: boolean;
  /** Present only while the user is deciding on a sweep. Nothing moves until they confirm. */
  sweepPreview?: { amount: string };
  diagnosis?: { headline: string; detail: string; actions: string[] };
  locked?: boolean;
}

export interface FlowState {
  boot: "loading" | "ready" | "fatal";
  fatal?: UiError;
  cfg?: PublicConfig;
  anchor: { status: "checking" | "ready" | "degraded" | "unreachable"; caps?: AnchorCapabilities; reasons: string[]; error?: UiError };
  wallet: { phase: "none" | "pending_deployment" | "ready"; contractId?: string; credentialId?: string; reason?: string; busy?: string; error?: UiError };
  /** `srt` is the balance of the currently selected asset; `byAsset` holds every configured asset, keyed `CODE:ISSUER`. */
  balances: { srt?: string; xlm?: string; sacDeployed?: boolean; byAsset?: Record<string, string>; loading: boolean; error?: UiError; at?: string };
  /** Every anchor the server is configured to use, and what the user has selected. */
  anchors: { id: string; homeDomain: string; assets: { code: string; issuer: string }[] }[];
  choice: { anchorId: string; assetCode: string };
  network: { status: "checking" | "online" | "offline"; ledger?: number; at?: string };
  withdrawal?: WithdrawalView;
  /** Unfinished operations on this device (need attention). */
  resumable: OperationRecord[];
  /** Testnet funding started from the app. */
  funding?: { busy?: string; error?: string };
  /** Every operation on this device, newest first (the activity list). */
  operations: OperationRecord[];
}

const idem = () => crypto.randomUUID().replaceAll("-", "");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const POLL_STATES = new Set<WithdrawalState>(["ANCHOR_WITHDRAWAL_CREATED", "ANCHOR_PAYMENT_CONFIRMED", "ANCHOR_PROCESSING", "SWEPT", "ANCHOR_TIMEOUT", "SWEEP_REVIEW_REQUIRED"]);

/** Retries only on errors that are expected while the network catches up (ingestion lag), never on real rejections. */
async function retry<T>(fn: () => Promise<T>, ok: (e: unknown) => boolean, attempts = 8, wait = 2000): Promise<T> {
  for (let i = 0; ; i++) { try { return await fn(); } catch (e) { if (i >= attempts - 1 || !ok(e)) throw e; await sleep(wait); } }
}
const lagging = (e: unknown) => ["TX_NOT_FOUND", "NETWORK_UNREACHABLE", "ILLEGAL_TRANSITION", "RELAY_NOT_READY", "TX_VERIFICATION_FAILED"].includes((e as { code?: string })?.code ?? "");

export class FlowController {
  private s: FlowState = { boot: "loading", anchor: { status: "checking", reasons: [] }, wallet: { phase: "none" }, balances: { loading: false }, anchors: [], choice: { anchorId: "", assetCode: "" }, network: { status: "checking" }, resumable: [], operations: [] };
  private listeners = new Set<() => void>();
  private kit?: SmartAccountKit; private api = new GangwayApi(process.env.NEXT_PUBLIC_API_BASE ?? "");
  private ports?: Ports; private server?: rpc.Server; private store?: OperationStore;
  private jwt?: string; private relayKey?: Keypair; private pollTimer?: ReturnType<typeof setTimeout>; private netTimer?: ReturnType<typeof setInterval>; private disposed = false;

  getState = (): FlowState => this.s;
  subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
  private started = false;
  /** Idempotent and reversible so React StrictMode's mount/unmount/mount cycle is harmless. */
  start() { this.disposed = false; if (!this.started) { this.started = true; void this.init(); } else if (!this.netTimer && this.s.boot === "ready") this.netTimer = setInterval(() => void this.refreshNetwork(), 30_000); }
  stop() { this.disposed = true; if (this.pollTimer) clearTimeout(this.pollTimer); if (this.netTimer) clearInterval(this.netTimer); this.netTimer = undefined; }
  private set(patch: Partial<FlowState>) { if (this.disposed) return; this.s = { ...this.s, ...patch }; this.listeners.forEach((l) => l()); }
  private setWd(patch: Partial<WithdrawalView>) { if (this.s.withdrawal) this.set({ withdrawal: { ...this.s.withdrawal, ...patch } }); }
  private setWallet(p: Partial<FlowState["wallet"]>) { this.set({ wallet: { ...this.s.wallet, ...p } }); }

  // ------------------------------------------------------------------------------------------- boot
  async init(): Promise<void> {
    let cfg: PublicConfig;
    try { cfg = readPublicConfig(); }
    catch (e) { this.set({ boot: "fatal", fatal: { title: "Gangway isn't configured", message: e instanceof Error ? e.message : "Missing configuration", hint: "Run `npm run setup`, then restart the dev server.", retryable: false } }); return; }
    this.ports = createPorts({ rpcUrl: cfg.rpcUrl, horizonUrl: cfg.horizonUrl, friendbotUrl: cfg.friendbotUrl });
    this.server = new rpc.Server(cfg.rpcUrl); this.store = new OperationStore(new IndexedDbStore());
    try { this.kit = createKit(cfg); } catch (e) { this.set({ boot: "fatal", fatal: describeError(e) }); return; }
    this.set({ cfg, boot: "ready", choice: { anchorId: cfg.anchorId, assetCode: cfg.assetCode } });
    await this.loadAnchors();
    void this.refreshNetwork();
    this.netTimer = setInterval(() => void this.refreshNetwork(), 30_000);
    await Promise.all([this.checkAnchor(), this.restore(), this.loadResumable()]);
  }

  /** Reads the configured anchors from the server; keeps the env default selected if it is on the list, else the first. */
  private async loadAnchors(): Promise<void> {
    try {
      const { anchors } = await this.api.anchors();
      const cur = this.s.choice;
      const a = anchors.find((x) => x.id === cur.anchorId) ?? anchors[0];
      const asset = a?.assets.find((x) => x.code === cur.assetCode) ?? a?.assets[0];
      this.set({ anchors, ...(a && asset ? { choice: { anchorId: a.id, assetCode: asset.code } } : {}) });
    } catch { /* the anchor check below reports the real problem */ }
  }

  async refreshNetwork(): Promise<void> {
    if (!this.server) return;
    try { const l = await this.server.getLatestLedger(); this.set({ network: { status: "online", ledger: l.sequence, at: new Date().toISOString() } }); }
    catch { this.set({ network: { ...this.s.network, status: "offline", at: new Date().toISOString() } }); }
  }

  /** Switch anchor and/or asset. Disabled mid-withdrawal (the UI hides it), re-verifies the anchor, refreshes balances. */
  async selectChoice(anchorId: string, assetCode: string): Promise<void> {
    if (this.s.withdrawal) return;
    const anchorChanged = anchorId !== this.s.choice.anchorId;
    this.set({ choice: { anchorId, assetCode } });
    if (anchorChanged) await this.checkAnchor();
    void this.refreshBalances();
  }

  async checkAnchor(): Promise<void> {
    const { anchorId, assetCode } = this.s.choice; this.set({ anchor: { status: "checking", reasons: [] } });
    try {
      const caps = await this.api.anchorInfo(anchorId, true);
      const a = caps.assets.find((x) => x.code === assetCode);
      const reasons: string[] = [];
      if (caps.network !== "yes") reasons.push("The anchor isn't confirmed as a Stellar testnet anchor.");
      if (caps.sep24.supported !== "yes") reasons.push(`Hosted withdrawals (SEP-24) aren't confirmed: ${caps.sep24.evidence.detail}`);
      if (!a || a.inToml !== "yes") reasons.push(`${assetCode} doesn't match the anchor's published asset list.`);
      else if (a.withdrawEnabled !== "yes") reasons.push(`The anchor doesn't currently report ${assetCode} withdrawals as enabled.`);
      if (caps.auth.sep45.supported === "no") reasons.push("The anchor doesn't support passkey-wallet (contract account) sign-in.");
      this.set({ anchor: { status: reasons.length ? "degraded" : "ready", caps, reasons } });
    } catch (e) { this.set({ anchor: { status: "unreachable", reasons: [], error: describeError(e) } }); }
  }

  private asset() { const a = this.s.anchor.caps?.assets.find((x) => x.code === this.s.choice.assetCode); if (!a) throw new Error("The anchor's asset isn't loaded yet."); return { code: a.code, issuer: a.issuer }; }
  private sac() { const a = this.asset(); return new Asset(a.code, a.issuer).contractId(this.s.cfg!.networkPassphrase); }

  // ------------------------------------------------------------------------------------------- wallet
  private deps() { return lifecycleDeps(this.kit!, this.server!); }
  private async wrap<T>(busy: string, fn: () => Promise<T>): Promise<T | undefined> {
    this.setWallet({ busy, error: undefined });
    try { return await fn(); } catch (e) {
      const u = describeError(e); const d = ((e as { details?: Record<string, string> }).details ?? {});
      // Offer "finish deployment" ONLY when a resumable credential actually exists; otherwise show the plain error.
      if (d.credentialId && (u.code === "WALLET_DEPLOYMENT_PENDING" || u.code === "WALLET_DEPLOYMENT_FAILED" || u.code === "WALLET_NOT_DEPLOYED"))
        this.setWallet({ phase: "pending_deployment", credentialId: d.credentialId, contractId: d.contractId, reason: u.hint, error: u });
      else this.setWallet({ error: u });
      return undefined;
    } finally { this.setWallet({ busy: undefined }); }
  }
  private onReady(w: { contractId: string; credentialId: string }) { this.setWallet({ phase: "ready", ...w, error: undefined, reason: undefined }); void this.refreshBalances(); }
  async restore() {
    try {
      const r = await restorePasskeyWallet(this.deps());
      if (r.phase === "ready") this.onReady(r.wallet);
      else if (r.phase === "pending_deployment") this.setWallet({ phase: "pending_deployment", credentialId: r.credentialId, contractId: r.contractId, reason: r.reason });
    } catch (e) { this.setWallet({ error: describeError(e) }); }
  }
  createWallet = () => this.wrap("Creating your passkey wallet…", async () => this.onReady(await createPasskeyWallet(this.deps(), "Gangway (testnet)", "Gangway wallet")));
  connectWallet = () => this.wrap("Waiting for your passkey…", async () => this.onReady(await connectPasskeyWallet(this.deps())));
  resumeWallet = () => this.wrap("Finishing wallet deployment…", async () => {
    const id = this.s.wallet.credentialId ?? (await this.kit!.credentials.getPending())[0]?.credentialId;
    if (!id) throw Object.assign(new Error("No unfinished wallet was found on this device."), { code: "WALLET_NOT_DEPLOYED" });
    this.onReady(await resumePasskeyWallet(this.deps(), id));
  });
  async disconnect() { await this.kit?.disconnect().catch(() => undefined); this.jwt = undefined; this.relayKey = undefined; this.set({ wallet: { phase: "none" }, balances: { loading: false }, withdrawal: undefined }); }

  /** Every distinct asset Gangway is configured to handle (across anchors); falls back to the selected one. */
  private configuredAssets(): { code: string; issuer: string }[] {
    const m = new Map<string, { code: string; issuer: string }>();
    for (const a of this.s.anchors) for (const x of a.assets) m.set(`${x.code}:${x.issuer}`, x);
    try { const x = this.asset(); m.set(`${x.code}:${x.issuer}`, x); } catch { /* anchor not loaded yet */ }
    return [...m.values()];
  }

  async getTestFunds() {
    const wallet = this.s.wallet.contractId; if (!wallet || !this.ports || this.s.funding?.busy) return;
    const step = (busy: string) => this.set({ funding: { busy } });
    step("Starting…");
    try {
      await getTestFunds({ ports: this.ports, horizonUrl: this.s.cfg!.horizonUrl, wallet, asset: this.asset(), amount: "10", onStep: step });
      this.set({ funding: undefined });
    } catch (e) { this.set({ funding: { error: e instanceof Error ? e.message : "Funding failed" } }); }
    await this.refreshBalances();
  }

  async refreshBalances() {
    const w = this.s.wallet.contractId; if (!w || !this.server || !this.ports) return;
    this.set({ balances: { ...this.s.balances, loading: true, error: undefined } });
    void this.refreshNetwork();
    try {
      const pass = this.s.cfg!.networkPassphrase;
      const xlm = await sacBalance(this.server, this.s.cfg!.nativeSac, w);
      const byAsset: Record<string, string> = {}; let selected: { bal: string; deployed: boolean } | undefined;
      for (const a of this.configuredAssets()) {
        const id = new Asset(a.code, a.issuer).contractId(pass);
        const deployed = await this.ports.soroban.sacDeployed(id);
        // A wallet cannot hold an asset whose contract does not exist yet, so its balance is truthfully zero.
        const bal = deployed ? await sacBalance(this.server, id, w) : "0.0000000";
        byAsset[`${a.code}:${a.issuer}`] = bal;
        let sel: { code: string; issuer: string } | undefined; try { sel = this.asset(); } catch { /* not loaded */ }
        if (sel && sel.code === a.code && sel.issuer === a.issuer) selected = { bal, deployed };
      }
      this.set({ balances: { xlm, srt: selected?.bal ?? "0.0000000", sacDeployed: selected?.deployed ?? false, byAsset, loading: false, at: new Date().toISOString() } });
    } catch (e) { this.set({ balances: { ...this.s.balances, loading: false, error: describeError(e) } }); }
  }

  // ------------------------------------------------------------------------------------------- withdrawal: start
  /** Validates, signs the anchor login with the passkey, creates the relay + encrypted vault, starts the SEP-24 withdrawal. */
  async startWithdrawal(amount: string): Promise<void> {
    const { wallet, balances, choice } = this.s;
    try {
      if (wallet.phase !== "ready" || !wallet.contractId) throw new Error("Connect your wallet first.");
      const n = toStroopsStrict(amount); if (n <= 0n) throw new Error("Enter an amount greater than zero.");
      if (balances.srt !== undefined && n > toStroopsStrict(balances.srt)) throw new Error(`You only have ${balances.srt} ${choice.assetCode} in this wallet.`);
      const lim = this.s.anchor.caps?.assets.find((a) => a.code === choice.assetCode)?.limits;
      if (lim?.min !== undefined && Number(amount) < lim.min) throw new Error(`The anchor's minimum is ${lim.min} ${choice.assetCode}.`);
      if (lim?.max !== undefined && Number(amount) > lim.max) throw new Error(`The anchor's maximum is ${lim.max} ${choice.assetCode}.`);
    } catch (e) { this.set({ withdrawal: undefined }); throw Object.assign(new Error(e instanceof Error ? e.message : "Invalid amount"), { code: "AMOUNT_OUT_OF_BOUNDS" }); }

    this.setWallet({ error: undefined });
    const shell = (patch: Partial<WithdrawalView>): void => this.set({ withdrawal: { ...(this.s.withdrawal ?? { op: undefined as unknown as OperationView, amount, relay: "", recoveryAcked: false, timeline: [], needsReauth: false }), ...patch } as WithdrawalView });
    shell({ busy: "Sign in to the anchor with your passkey…", error: undefined });
    try {
      await this.authenticate();
      const kp = generateRelayKeypair(); const code = generateRecoveryCode();
      shell({ busy: "Starting your withdrawal with the anchor…" });
      const created = await this.api.createWithdrawal(this.jwt!, idem(), { anchorId: choice.anchorId, walletAddress: wallet.contractId!, relayAddress: kp.publicKey(), assetCode: choice.assetCode, amount });
      const vault = await encryptRelaySecret({ secret: kp.secret(), passphrase: code, operationId: created.operationId });
      await this.store!.saveVault(created.operationId, vault);
      await this.store!.saveOperation({ id: created.operationId, anchorId: choice.anchorId, wallet: wallet.contractId!, relay: kp.publicKey(), assetCode: choice.assetCode, operationToken: created.operationToken, state: created.state, interactiveUrl: created.interactiveUrl, timeline: [{ at: new Date().toISOString(), event: "withdrawal.created" }, ...(created.accountParamOmitted ? [{ at: new Date().toISOString(), event: "anchor.account_param_omitted", detail: "anchor refused the relay as payment source; continued without it" }] : [])], updatedAt: "" });
      this.relayKey = kp;
      shell({ op: created, amount, relay: kp.publicKey(), recoveryCode: code, recoveryAcked: false, interactiveUrl: created.interactiveUrl, busy: undefined, timeline: await this.timeline(created.operationId) });
      void this.loadResumable();
    } catch (e) { this.setWd({ busy: undefined, error: describeError(e) }); if (!this.s.withdrawal?.op) this.set({ withdrawal: undefined, wallet: { ...this.s.wallet, error: describeError(e) } }); }
  }

  private async authenticate() {
    this.jwt = await authenticateSep45({ kit: this.kit!, api: this.api, cfg: { ...this.s.cfg!, anchorId: this.s.choice.anchorId }, rpcServer: this.server! });
    if (this.s.withdrawal) this.setWd({ needsReauth: false });
  }
  async reauthenticate() { this.setWd({ busy: "Signing in with your passkey…", error: undefined }); try { await this.authenticate(); this.setWd({ busy: undefined }); await this.refresh(); } catch (e) { this.setWd({ busy: undefined, error: describeError(e) }); } }

  /** The user confirms they stored the recovery code; only then do we open the anchor's window (a user gesture, so popups are allowed). */
  acknowledgeRecovery() {
    const w = this.s.withdrawal; if (!w) return;
    this.setWd({ recoveryCode: undefined, recoveryAcked: true });
    if (w.interactiveUrl) window.open(w.interactiveUrl, "gangway-anchor", "noopener,noreferrer,width=480,height=720");
    this.startPolling();
  }
  reopenAnchorWindow() { const u = this.s.withdrawal?.interactiveUrl; if (u) window.open(u, "gangway-anchor", "noopener,noreferrer,width=480,height=720"); }

  async downloadRecoveryFile() {
    const w = this.s.withdrawal; if (!w) return; const blob = await this.store!.getVault(w.op.operationId); if (!blob) return;
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([JSON.stringify(blob, null, 2)], { type: "application/json" }));
    a.download = `gangway-recovery-${w.op.operationId.slice(0, 8)}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  // ------------------------------------------------------------------------------------------- polling + refresh
  private startPolling() { if (this.pollTimer) clearTimeout(this.pollTimer); const tick = async () => { await this.refresh(); const st = this.s.withdrawal?.op?.state; if (!this.disposed && st && POLL_STATES.has(st) && !this.s.withdrawal?.needsReauth) this.pollTimer = setTimeout(tick, 5000); }; this.pollTimer = setTimeout(tick, 2500); }
  async refresh() {
    const w = this.s.withdrawal; if (!w?.op || !this.jwt) { if (w?.op) this.setWd({ needsReauth: true }); return; }
    try {
      const v = await this.api.refresh(w.op.operationId, w.op.operationToken, this.jwt);
      await this.persist(v, `status.${v.anchorStatus ?? "unknown"}`, true);
      if (TERMINAL.has(v.state) && this.pollTimer) clearTimeout(this.pollTimer);
    } catch (e) {
      const u = describeError(e);
      if (u.code === "UNAUTHENTICATED") this.setWd({ needsReauth: true, error: undefined });
      else if (u.code !== "INSTRUCTIONS_NOT_READY") this.setWd({ error: u });
    }
  }
  private async persist(v: OperationView, event?: string, dedupe = false) {
    const id = v.operationId;
    await this.store!.update(id, (o) => ({ ...o, operationToken: v.operationToken, state: v.state, timeline: event && !(dedupe && o.timeline.at(-1)?.event === event) ? [...o.timeline, { at: new Date().toISOString(), event }] : o.timeline }));
    this.setWd({ op: v, timeline: await this.timeline(id), error: undefined });
    void this.loadResumable();
  }
  private async timeline(id: string) { return (await this.store?.getOperation(id))?.timeline ?? []; }
  async loadResumable() {
    if (!this.store) return;
    const all = await this.store.listOperations();
    const sorted = [...all].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    this.set({ operations: sorted, resumable: sorted.filter((o) => !TERMINAL.has(o.state as WithdrawalState) && o.id !== this.s.withdrawal?.op?.operationId) });
  }

  // ------------------------------------------------------------------------------------------- withdrawal: authorize + pay
  /**
   * ONE explicit user action: "I reviewed the exact instructions and authorise this payment."
   * Re-derives its position from the server's state each time, so it is safe to call again after any failure or reload.
   */
  async authorizeAndPay(): Promise<void> {
    const w0 = this.s.withdrawal; if (!w0?.op?.instructions || !this.relayKey) return;
    const ins = w0.op.instructions; const id = w0.op.operationId; const relay = this.relayKey; const asset = this.asset();
    const step = (busy: string) => this.setWd({ busy, error: undefined });
    try {
      step("Recording what you reviewed…");
      const digest = await instructionsDigest(ins);
      await this.store!.update(id, (o) => ({ ...o, confirmedInstructionsDigest: digest }));
      await this.store!.addTimeline(id, { event: "user.confirmed_instructions", detail: `${ins.amount} ${ins.asset.code} → ${ins.anchorAccount.slice(0, 6)}…, memo ${ins.memo}` });

      let op = this.s.withdrawal!.op;
      if (op.state === "USER_REVIEW_REQUIRED") {
        step("Preparing the temporary relay account…");
        await prepareRelayAccount({ ports: this.ports!, store: this.store!, operationId: id, relay, asset });
        step("Checking the asset contract…");
        const sac = await ensureSacDeployed(this.ports!, relay, new Asset(asset.code, asset.issuer));
        if (sac.deployedNow) { await this.store!.addTimeline(id, { event: "sac.deployed", txHash: sac.hash }); for (let i = 0; i < 15 && !(await this.ports!.soroban.sacDeployed(sac.contractId)); i++) await sleep(2000); }
        const v = await retry(() => this.api.relay(id, op.operationToken, "ready"), lagging); await this.persist(v, "relay.ready"); op = v;
      }
      if (op.state === "RELAY_READY") {
        const have = await this.ports!.classic.balances(relay.publicKey(), asset);
        let hash: string | undefined;
        if (!have || toStroopsStrict(have.asset) < toStroopsStrict(ins.amount)) {
          step("Approve the transfer to the relay with your passkey…");
          hash = (await transferToRelay(this.kit!, this.sac(), relay.publicKey(), ins.amount)).hash;
          await this.store!.addTimeline(id, { event: "wallet.transfer_to_relay", txHash: hash });
        } // else: an interrupted earlier attempt already funded the relay; never send twice.
        step("Confirming the relay received the funds…");
        const v = await retry(() => this.api.relay(id, op.operationToken, "funded", hash), lagging, 10); await this.persist(v, "relay.funded"); op = v;
        void this.refreshBalances();
      }
      if (op.state === "RELAY_FUNDED" || op.state === "ANCHOR_PAYMENT_SUBMITTED" || op.state === "PAYMENT_FAILED") {
        step("Sending the exact payment to the anchor…");
        const r = await payAnchor({ ports: this.ports!, store: this.store!, operationId: id, relay, instructions: ins, confirmedDigest: digest });
        if (r.outcome === "PENDING") throw Object.assign(new Error("The payment was submitted but the network hasn't confirmed it yet. Press retry to check again; it will not be sent twice."), { code: "TX_NOT_FOUND" });
        step("Verifying the payment on-chain…");
        const v = await retry(() => this.api.payment(id, op.operationToken, r.hash, idem()), lagging, 8);
        await this.persist(v, v.verified ? "payment.verified" : "payment.rejected");
        if (!v.verified) throw Object.assign(new Error(v.detail ?? "The payment didn't match the anchor's instructions."), { code: "TX_VERIFICATION_FAILED", details: { reason: v.reason } });
      }
      this.setWd({ busy: undefined }); this.startPolling();
    } catch (e) { this.setWd({ busy: undefined, error: describeError(e) }); await this.syncFromServer(); }
  }

  /** After an error, re-read the authoritative state so the UI never shows a step that didn't happen. */
  private async syncFromServer() {
    const w = this.s.withdrawal; if (!w?.op) return;
    try { const v = await this.api.relay(w.op.operationId, w.op.operationToken, "inspect"); await this.persist(v); this.setWd({ diagnosis: v.diagnosis, relayBalance: v.relay.assetBalance }); } catch { /* keep what we have */ }
  }

  async cancelBeforeFunding() {
    const w = this.s.withdrawal; if (!w?.op) return; this.setWd({ busy: "Cancelling…" });
    try { const v = await this.api.event(w.op.operationId, w.op.operationToken, "CANCEL"); await this.persist(v, "user.cancelled"); this.setWd({ busy: undefined }); }
    catch (e) { this.setWd({ busy: undefined, error: describeError(e) }); }
  }

  // ------------------------------------------------------------------------------------------- sweep (separately authorised)
  async previewSweep() {
    const w = this.s.withdrawal; if (!w || !this.relayKey) return;
    try { const b = await this.ports!.classic.balances(this.relayKey.publicKey(), this.asset()); const amt = b?.asset ?? "0"; this.setWd({ relayBalance: amt, sweepPreview: toStroopsStrict(amt) > 0n ? { amount: amt } : undefined, error: toStroopsStrict(amt) > 0n ? undefined : { title: "Nothing to return", message: "The relay holds no balance.", retryable: false } }); }
    catch (e) { this.setWd({ error: describeError(e) }); }
  }
  cancelSweepPreview() { this.setWd({ sweepPreview: undefined }); }
  /** Moves exactly the previewed relay balance to the user's own wallet. Only reachable from the confirmation button. */
  async confirmSweep() {
    const w = this.s.withdrawal; if (!w?.sweepPreview || !this.relayKey) return;
    const id = w.op.operationId; this.setWd({ busy: "Returning funds to your wallet…", error: undefined });
    try {
      let cur = w.op;
      if (!["SWEEP_REVIEW_REQUIRED", "RESCUE_REQUIRED", "RESCUE_SUBMITTED"].includes(cur.state)) { cur = await this.api.event(id, cur.operationToken, "RESCUE_START"); await this.persist(cur, "rescue.started"); }
      const rec = await this.store!.getOperation(id); if (!rec) throw new Error("This operation isn't stored on this device, so the destination can't be confirmed.");
      // The destination is the wallet this operation was created for, never whichever wallet happens to be connected now.
      const r = await sweepToWallet({ ports: this.ports!, store: this.store!, operationId: id, relay: this.relayKey, walletContract: rec.wallet, asset: this.asset(), amount: w.sweepPreview.amount });
      if (r.outcome === "PENDING") throw Object.assign(new Error("The return transfer was submitted but isn't confirmed yet. Retry to check; it won't be sent twice."), { code: "TX_NOT_FOUND" });
      const v = await retry(() => this.api.sweep(id, cur.operationToken, r.hash, idem()), lagging, 8);
      await this.persist(v, v.verified ? "sweep.verified" : "sweep.rejected");
      if (!v.verified) throw Object.assign(new Error(v.detail ?? "The return transfer didn't verify."), { code: "TX_VERIFICATION_FAILED", details: { reason: v.reason } });
      this.setWd({ busy: undefined, sweepPreview: undefined }); void this.refreshBalances(); this.startPolling();
    } catch (e) { this.setWd({ busy: undefined, error: describeError(e) }); await this.syncFromServer(); }
  }

  // ------------------------------------------------------------------------------------------- recovery after reload
  /** Loads an interrupted operation using only the stored token (no anchor login needed to inspect or return funds). */
  async openOperation(id: string, recoveryCode: string): Promise<void> {
    const rec = await this.store!.getOperation(id); if (!rec) throw Object.assign(new Error("That operation isn't stored on this device."), { code: "RESCUE_NOT_AVAILABLE" });
    const blob = await this.store!.getVault(id);
    if (!blob) throw Object.assign(new Error("The encrypted relay key isn't stored on this device. Gangway's servers never hold it, so it can't be recovered here. If you downloaded a recovery file, restore it."), { code: "RESCUE_NOT_AVAILABLE" });
    let key: Keypair;
    try { key = Keypair.fromSecret(await decryptRelaySecret(validateVaultBlob(blob), recoveryCode.trim())); }
    catch { throw Object.assign(new Error("That recovery code didn't unlock this operation. Check it and try again."), { code: "UNAUTHENTICATED" }); }
    if (key.publicKey() !== rec.relay) throw Object.assign(new Error("That recovery code unlocked a different key than this operation's relay."), { code: "UNAUTHENTICATED" });
    this.relayKey = key;
    // The sweep must use THIS operation's anchor and asset, whatever is currently selected.
    if (this.s.choice.anchorId !== rec.anchorId || this.s.choice.assetCode !== rec.assetCode || !this.s.anchor.caps) { this.set({ choice: { anchorId: rec.anchorId, assetCode: rec.assetCode } }); await this.checkAnchor(); }
    const v = await this.api.relay(id, rec.operationToken, "inspect");
    this.set({ withdrawal: { op: v, amount: v.instructions?.amount ?? "", relay: rec.relay, recoveryAcked: true, interactiveUrl: rec.interactiveUrl, timeline: rec.timeline, needsReauth: !this.jwt, relayBalance: v.relay.assetBalance, diagnosis: v.diagnosis } });
    await this.persist(v, "recovery.opened");
    if (this.jwt) this.startPolling();
  }
  closeWithdrawal() { if (this.pollTimer) clearTimeout(this.pollTimer); this.relayKey = undefined; this.set({ withdrawal: undefined }); void this.loadResumable(); void this.refreshBalances(); }
}
