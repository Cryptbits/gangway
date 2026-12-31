import { z } from "zod";
import { StrKey } from "@stellar/stellar-sdk";
import { GangwayError } from "../../domain/errors/errors";
import { TESTNET_PASSPHRASE } from "../../shared/constants";
import { validateSep45Challenge, Sep45ChallengeError } from "../../protocol/sep45-challenge";
import { validateSep10Challenge, Sep10ChallengeError } from "../../protocol/sep10-challenge";
import { safeAnchorError, type AnchorHttp } from "../anchors/anchor-client";
import type { AnchorCapabilities } from "../anchors/capability-discovery";
import type { AnchorConfig } from "../config/anchors";

export type AuthMethod = "sep10" | "sep45";

const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;
const TokenResponse = z.object({ token: z.string().regex(JWT_RE).max(4096) });
const Sep45Challenge = z.object({ authorization_entries: z.string().max(65_536), network_passphrase: z.string().optional() });
const Sep10Challenge = z.object({ transaction: z.string().max(65_536), network_passphrase: z.string().optional() });

function wrapChallenge<T>(fn: () => T): T {
  try { return fn(); } catch (e) {
    if (e instanceof Sep45ChallengeError || e instanceof Sep10ChallengeError) throw new GangwayError("CHALLENGE_INVALID", e.message);
    throw e;
  }
}

function endpointFor(caps: AnchorCapabilities, method: AuthMethod): { endpoint: string; webAuthDomain: string; contractId?: string; signingKey: string } {
  const a = caps.auth[method];
  // Advertised and not positively unsupported. The challenge request that follows IS the verification (and is surfaced truthfully if refused).
  if (a.supported === "no" || !a.endpoint || (method === "sep45" && !caps.auth.sep45.contractId))
    throw new GangwayError("CAPABILITY_UNKNOWN", `${method.toUpperCase()} is not available for this anchor: ${a.evidence.detail}`);
  if (!caps.signingKey) throw new GangwayError("CAPABILITY_UNKNOWN", "Anchor has no verifiable SIGNING_KEY");
  return { endpoint: a.endpoint, webAuthDomain: new URL(a.endpoint).host, contractId: method === "sep45" ? caps.auth.sep45.contractId : undefined, signingKey: caps.signingKey };
}

function assertAccountForMethod(method: AuthMethod, account: string): void {
  const ok = method === "sep45" ? StrKey.isValidContract(account) : StrKey.isValidEd25519PublicKey(account);
  if (!ok) throw new GangwayError("BAD_REQUEST", method === "sep45" ? "SEP-45 requires a contract (C...) account" : "SEP-10 requires a classic (G...) account");
}

/** Relays the anchor's challenge after validating it. The backend never signs or alters challenges. */
export async function requestChallenge(http: AnchorHttp, anchor: AnchorConfig, caps: AnchorCapabilities, method: AuthMethod, account: string) {
  assertAccountForMethod(method, account);
  const ep = endpointFor(caps, method);
  const url = `${ep.endpoint}?account=${encodeURIComponent(account)}&home_domain=${encodeURIComponent(anchor.homeDomain)}`;
  const r = await http.get(url);
  if (r.status !== 200) throw new GangwayError("ANCHOR_REJECTED", safeAnchorError(r.json), { anchorStatus: r.status });

  if (method === "sep45") {
    const p = Sep45Challenge.safeParse(r.json);
    if (!p.success) throw new GangwayError("ANCHOR_BAD_RESPONSE", "Anchor returned an unexpected SEP-45 challenge");
    if (p.data.network_passphrase && p.data.network_passphrase !== TESTNET_PASSPHRASE) throw new GangwayError("CHALLENGE_INVALID", "Challenge is for a different network");
    wrapChallenge(() => validateSep45Challenge(p.data.authorization_entries, {
      clientAccount: account, homeDomain: anchor.homeDomain, webAuthDomain: ep.webAuthDomain, webAuthContractId: ep.contractId!,
      serverSigningKey: ep.signingKey, networkPassphrase: TESTNET_PASSPHRASE, checkServerSignature: true,
    }));
    return { method, challenge: p.data.authorization_entries, networkPassphrase: TESTNET_PASSPHRASE, expected: { homeDomain: anchor.homeDomain, webAuthDomain: ep.webAuthDomain, webAuthContractId: ep.contractId!, serverSigningKey: ep.signingKey } };
  }
  const p = Sep10Challenge.safeParse(r.json);
  if (!p.success) throw new GangwayError("ANCHOR_BAD_RESPONSE", "Anchor returned an unexpected SEP-10 challenge");
  wrapChallenge(() => validateSep10Challenge(p.data.transaction, {
    clientAccount: account, homeDomain: anchor.homeDomain, webAuthDomain: ep.webAuthDomain, serverSigningKey: ep.signingKey, networkPassphrase: TESTNET_PASSPHRASE,
  }));
  return { method, challenge: p.data.transaction, networkPassphrase: TESTNET_PASSPHRASE, expected: { homeDomain: anchor.homeDomain, webAuthDomain: ep.webAuthDomain, serverSigningKey: ep.signingKey } };
}

/** Forwards a client-signed challenge and returns the JWT. The JWT is returned, never stored or logged. */
export async function exchangeToken(http: AnchorHttp, anchor: AnchorConfig, caps: AnchorCapabilities, method: AuthMethod, account: string, signed: string) {
  assertAccountForMethod(method, account);
  const ep = endpointFor(caps, method);
  let body: Record<string, string>;
  if (method === "sep45") {
    wrapChallenge(() => validateSep45Challenge(signed, {
      clientAccount: account, homeDomain: anchor.homeDomain, webAuthDomain: ep.webAuthDomain, webAuthContractId: ep.contractId!,
      serverSigningKey: ep.signingKey, networkPassphrase: TESTNET_PASSPHRASE, checkServerSignature: true, requireClientSignature: true,
    }));
    body = { authorization_entries: signed };
  } else {
    const tx = wrapChallenge(() => validateSep10Challenge(signed, {
      clientAccount: account, homeDomain: anchor.homeDomain, webAuthDomain: ep.webAuthDomain, serverSigningKey: ep.signingKey, networkPassphrase: TESTNET_PASSPHRASE,
    }));
    if (tx.signatures.length < 2) throw new GangwayError("CHALLENGE_INVALID", "Challenge is not signed by the client");
    body = { transaction: signed };
  }
  const r = await http.postJson(ep.endpoint, body);
  if (r.status !== 200) throw new GangwayError("ANCHOR_REJECTED", safeAnchorError(r.json), { anchorStatus: r.status });
  const t = TokenResponse.safeParse(r.json);
  if (!t.success) throw new GangwayError("ANCHOR_BAD_RESPONSE", "Anchor returned an unexpected token response");
  return t.data.token;
}

/** Reads (does not verify) JWT claims. Used only for sanity checks; the anchor is the verifier. */
export function readJwtClaims(jwt: string): { sub?: string; exp?: number } {
  try {
    const c = JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString("utf8")) as { sub?: unknown; exp?: unknown };
    return { sub: typeof c.sub === "string" ? c.sub : undefined, exp: typeof c.exp === "number" ? c.exp : undefined };
  } catch { return {}; }
}
