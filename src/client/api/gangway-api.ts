import type { OperationView } from "../../server/withdrawals/withdrawal-service";
import type { AnchorCapabilities } from "../../server/anchors/capability-discovery";

export class ApiError extends Error {
  constructor(readonly code: string, message: string, readonly status: number, readonly details?: unknown) { super(message); }
}

/** Thin typed client for Gangway's own API. The anchor JWT is held in memory by the caller and sent per request. */
export class GangwayApi {
  constructor(private readonly base = "", private readonly fetchImpl: typeof fetch = (...a) => fetch(...a)) {}

  private async req<T>(method: string, path: string, opts: { body?: unknown; jwt?: string; op?: string; idem?: string } = {}): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    if (opts.jwt) headers.authorization = `Bearer ${opts.jwt}`;
    if (opts.op) headers["x-gangway-operation"] = opts.op;
    if (opts.idem) headers["idempotency-key"] = opts.idem;
    const r = await this.fetchImpl(`${this.base}${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
    const j = (await r.json().catch(() => ({}))) as { error?: { code: string; message: string; details?: unknown } };
    if (!r.ok) throw new ApiError(j.error?.code ?? "INTERNAL", j.error?.message ?? `HTTP ${r.status}`, r.status, j.error?.details);
    return j as T;
  }

  health() { return this.req<{ status: string; network: string; anchors: string[] }>("GET", "/api/health"); }
  anchors() { return this.req<{ anchors: { id: string; homeDomain: string; assets: { code: string; issuer: string }[] }[] }>("GET", "/api/anchors"); }
  anchorInfo(anchorId: string, refresh = false) { return this.req<AnchorCapabilities>("GET", `/api/anchors/${anchorId}/info${refresh ? "?refresh=1" : ""}`); }
  challenge(anchorId: string, body: { method: "sep10" | "sep45"; account: string }) {
    return this.req<{ method: string; challenge: string; networkPassphrase: string; expected: { homeDomain: string; webAuthDomain: string; webAuthContractId?: string; serverSigningKey: string } }>("POST", `/api/auth/${anchorId}/challenge`, { body });
  }
  token(anchorId: string, body: { method: "sep10" | "sep45"; account: string; signedChallenge: string }) {
    return this.req<{ token: string }>("POST", `/api/auth/${anchorId}/token`, { body });
  }
  createWithdrawal(jwt: string, idem: string, body: { anchorId: string; walletAddress: string; relayAddress: string; assetCode: string; amount: string }) {
    return this.req<OperationView & { interactiveUrl: string; accountParamOmitted?: boolean }>("POST", "/api/withdrawals", { body, jwt, idem });
  }
  refresh(id: string, token: string, jwt: string) { return this.req<OperationView>("GET", `/api/withdrawals/${id}`, { jwt, op: token }); }
  relay(id: string, token: string, phase: "ready" | "funded" | "inspect", fundingTxHash?: string) {
    return this.req<OperationView & { relay: { address: string; exists: boolean; nativeBalance: string; hasTrustline: boolean; assetBalance: string }; diagnosis: { situation: string; headline: string; detail: string; actions: string[] } }>(
      "POST", `/api/withdrawals/${id}/relay`, { body: { phase, ...(fundingTxHash ? { fundingTxHash } : {}) }, op: token });
  }
  payment(id: string, token: string, txHash: string, idem: string) {
    return this.req<OperationView & { verified: boolean; reason?: string; detail?: string }>("POST", `/api/withdrawals/${id}/payment`, { body: { txHash }, op: token, idem });
  }
  sweep(id: string, token: string, txHash: string, idem: string) {
    return this.req<OperationView & { verified: boolean; reason?: string; detail?: string }>("POST", `/api/withdrawals/${id}/sweep`, { body: { txHash }, op: token, idem });
  }
  event(id: string, token: string, event: "CANCEL" | "RESCUE_START" | "RECOVERY_MISSING" | "SWEEP_REVIEW") {
    return this.req<OperationView>("POST", `/api/withdrawals/${id}/events`, { body: { event }, op: token });
  }
}
