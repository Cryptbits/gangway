import { GangwayError } from "../../domain/errors/errors";
import { allowlistedFetch, AnchorFetchError, DisallowedOriginError, ResponseTooLargeError, type NetworkFailureKind } from "../security/allowlisted-fetch";
import type { AnchorConfig } from "../config/anchors";

export interface HttpResult { status: number; json: unknown; /** false when the body was empty or not valid JSON */ parsed?: boolean }

/** All outbound anchor traffic goes through here: allowlisted origins only, JSON only, bounded. */
export class AnchorHttp {
  constructor(private readonly anchor: AnchorConfig, private readonly fetchImpl?: typeof fetch) {}

  get origins(): readonly string[] { return this.anchor.allowedOrigins; }

  private async call(url: string, init: RequestInit): Promise<HttpResult> {
    let res;
    try {
      res = await allowlistedFetch(url, { allowedOrigins: this.anchor.allowedOrigins, init, fetchImpl: this.fetchImpl });
    } catch (e) {
      throw toGangwayError(e);
    }
    let json: unknown = undefined;
    let parsed = false;
    if (res.text.length) {
      try { json = JSON.parse(res.text); parsed = true; } catch { json = undefined; }
    }
    return { status: res.status, json, parsed };
  }

  async getText(url: string): Promise<{ status: number; text: string }> {
    try {
      const r = await allowlistedFetch(url, { allowedOrigins: this.anchor.allowedOrigins, fetchImpl: this.fetchImpl, init: { headers: { accept: "text/plain, */*" } } });
      return { status: r.status, text: r.text };
    } catch (e) {
      throw toGangwayError(e);
    }
  }

  get(url: string, jwt?: string): Promise<HttpResult> {
    return this.call(url, { method: "GET", headers: { accept: "application/json", ...(jwt ? { authorization: `Bearer ${jwt}` } : {}) } });
  }
  postJson(url: string, body: unknown, jwt?: string): Promise<HttpResult> {
    return this.call(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...(jwt ? { authorization: `Bearer ${jwt}` } : {}) },
      body: JSON.stringify(body),
    });
  }
  /** SEP-24 interactive endpoints take multipart/form-data. */
  postForm(url: string, fields: Record<string, string>, jwt?: string): Promise<HttpResult> {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    return this.call(url, { method: "POST", headers: { accept: "application/json", ...(jwt ? { authorization: `Bearer ${jwt}` } : {}) }, body: fd });
  }
}

/** Anchor error bodies are untrusted: surface only a short, printable `error` string. */
export function safeAnchorError(json: unknown): string {
  const e = (json as { error?: unknown } | undefined)?.error;
  if (typeof e !== "string") return "The anchor rejected the request";
  return e.replace(/[^\x20-\x7E]/g, "").slice(0, 200) || "The anchor rejected the request";
}

/** What a person can actually do about each class of transport failure. Never suggests weakening TLS or the allowlist. */
export function remediationHint(kind: NetworkFailureKind, code?: string): string {
  switch (kind) {
    case "tls":
      return `Node could not verify the server's TLS certificate${code ? ` (${code})` : ""}. curl uses your operating system's trust store, but Node uses its own bundled CA list. ` +
        "If your network, VPN or antivirus inspects HTTPS, start Node with NODE_OPTIONS=--use-system-ca (Node 22.15+/23.8+) or point NODE_EXTRA_CA_CERTS at your organisation's root certificate. Gangway never disables certificate checks.";
    case "dns":
      return "The anchor's hostname did not resolve from this Node process. Check DNS/VPN settings; compare with `node -e \"require('dns').lookup('testanchor.stellar.org',console.log)\"`.";
    case "timeout":
    case "connection":
      return "A connection could not be established or timed out. curl honours HTTPS_PROXY, but Node's fetch ignores it unless NODE_USE_ENV_PROXY=1 is set (Node 22.21+/24+). " +
        "An IPv6-only/IPv4-only network can also cause this; try NODE_OPTIONS=--dns-result-order=ipv4first. Run `npm run testnet:diagnose` for a step-by-step comparison.";
    case "redirect":
      return "The anchor answered with a redirect that Gangway will not follow (it left the allowlisted origins, or the request was not a GET). Check the target in the details and the anchor's EXTRA_ORIGINS setting.";
    case "aborted":
      return "The request was aborted before completing.";
    default:
      return "The request failed for a reason Node did not classify. See cause details, or run `npm run testnet:diagnose`.";
  }
}

/** Converts any transport error into a GangwayError that keeps the real cause visible (safe fields only). */
export function toGangwayError(e: unknown): GangwayError {
  if (e instanceof GangwayError) return e;
  if (e instanceof DisallowedOriginError)
    return new GangwayError("ANCHOR_BAD_RESPONSE", "Anchor advertised an endpoint outside its allowlisted origins", { origin: e.origin });
  if (e instanceof ResponseTooLargeError) return new GangwayError("ANCHOR_BAD_RESPONSE", "Anchor response was larger than the allowed limit");
  if (e instanceof AnchorFetchError) {
    const label = `${e.kind}${e.info.causeCode ? `: ${e.info.causeCode}` : ""}`;
    return new GangwayError("ANCHOR_UNREACHABLE", `Could not reach the anchor (${label})`, {
      failureKind: e.kind, causeCode: e.info.causeCode, causeMessage: e.info.causeMessage, host: e.info.host, path: e.info.path,
      elapsedMs: e.info.elapsedMs, ...(e.info.redirectTo ? { redirectTo: e.info.redirectTo } : {}), hint: remediationHint(e.kind, e.info.causeCode),
    });
  }
  return new GangwayError("ANCHOR_UNREACHABLE", "Could not reach the anchor (unclassified error)", {
    failureKind: "unknown", causeMessage: e instanceof Error ? e.message.replace(/[^\x20-\x7E]/g, "").slice(0, 200) : undefined, hint: remediationHint("unknown"),
  });
}
