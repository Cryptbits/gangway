import { z } from "zod";
import { Buffer } from "buffer";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "../../shared/constants";
import { GangwayError } from "../../domain/errors/errors";
import { validateSep45Challenge } from "../../protocol/sep45-challenge";
import { validateSep10Challenge } from "../../protocol/sep10-challenge";
import type { AnchorConfig, AssetRef } from "../config/anchors";
import { AnchorHttp, safeAnchorError } from "./anchor-client";
import { fetchStellarToml, type StellarToml } from "./stellar-toml";

export type Tri = "yes" | "no" | "unknown";

/**
 * What we actually learned about one capability. `confirmed` is the ONLY status that yields `supported: "yes"`;
 * a URL in stellar.toml alone is `inconclusive` (advertised, not exercised).
 */
export type ProbeStatus =
  | "confirmed"        // the endpoint answered correctly and the response passed validation
  | "unsupported"      // the anchor positively says it does not support this
  | "not_advertised"   // stellar.toml does not declare it (absence is NOT proof of non-support)
  | "network_failure"  // no HTTP response: DNS / TLS / timeout / connection / refused redirect
  | "http_failure"     // an HTTP response with an error status
  | "invalid_response" // HTTP 200 but the body was not what the protocol requires
  | "inconclusive";    // advertised but not exercised, or the probe could not decide
export interface CapabilityEvidence {
  status: ProbeStatus;
  /** One safe, human-readable sentence about what was observed. */
  detail: string;
  httpStatus?: number;
  /** Present for network failures: classified kind + OS/TLS code. */
  failure?: { kind: string; code?: string; message?: string; hint?: string };
}
const triOf = (e: CapabilityEvidence): Tri => (e.status === "confirmed" ? "yes" : e.status === "unsupported" ? "no" : "unknown");

const num = z.number().nonnegative().optional();
const WithdrawAssetInfo = z.object({
  enabled: z.boolean(), min_amount: num, max_amount: num, fee_fixed: num, fee_percent: num, fee_minimum: num,
}).loose();
const InfoSchema = z.object({
  withdraw: z.record(z.string(), WithdrawAssetInfo).optional(),
  deposit: z.record(z.string(), z.object({ enabled: z.boolean() }).loose()).optional(),
}).loose();

export interface AssetCapability {
  code: string; issuer: string; configured: boolean;
  inToml: Tri; withdrawEnabled: Tri;
  limits?: { min?: number; max?: number };
  fees?: { fixed?: number; percent?: number; minimum?: number };
}
export interface AnchorCapabilities {
  anchorId: string; displayName: string; homeDomain: string; checkedAt: string;
  network: Tri;
  signingKey?: string;
  /** Outcome of fetching and parsing stellar.toml (if this failed we could not have produced the object at all). */
  toml: CapabilityEvidence;
  sep24: { supported: Tri; transferServer?: string; evidence: CapabilityEvidence };
  auth: {
    sep10: { supported: Tri; endpoint?: string; evidence: CapabilityEvidence };
    sep45: { supported: Tri; endpoint?: string; contractId?: string; evidence: CapabilityEvidence };
  };
  assets: AssetCapability[];
  warnings: string[];
}

function endpointOk(url: string | undefined, origins: readonly string[]): string | undefined {
  if (!url) return undefined;
  try { const u = new URL(url); return u.protocol === "https:" && origins.includes(u.origin) ? u.toString().replace(/\/$/, "") : undefined; }
  catch { return undefined; }
}

/** Pure normalisation, separated from I/O so fixtures can exercise it. Never infers capability from absence. */
export interface Probes { sep24?: CapabilityEvidence; sep10?: CapabilityEvidence; sep45?: CapabilityEvidence }

export function normalizeCapabilities(
  anchor: AnchorConfig, toml: StellarToml, info: unknown | undefined, now = new Date(), probes: Probes = {},
): AnchorCapabilities {
  const warnings: string[] = [];
  const origins = anchor.allowedOrigins;

  const network: Tri = toml.NETWORK_PASSPHRASE === undefined ? "unknown" : toml.NETWORK_PASSPHRASE === TESTNET_PASSPHRASE ? "yes" : "no";
  if (network === "no") warnings.push("Anchor stellar.toml declares a non-testnet network passphrase");
  if (network === "unknown") warnings.push("Anchor stellar.toml does not declare NETWORK_PASSPHRASE");

  const rawSep24 = toml.TRANSFER_SERVER_SEP0024;
  const transferServer = endpointOk(rawSep24, origins);
  if (rawSep24 && !transferServer) warnings.push("SEP-24 endpoint is outside the allowlisted anchor origins and was ignored");

  const rawSep10 = toml.WEB_AUTH_ENDPOINT; const sep10 = endpointOk(rawSep10, origins);
  if (rawSep10 && !sep10) warnings.push("SEP-10 endpoint is outside the allowlisted anchor origins and was ignored");
  const rawSep45 = toml.WEB_AUTH_FOR_CONTRACTS_ENDPOINT; const sep45 = endpointOk(rawSep45, origins);
  if (rawSep45 && !sep45) warnings.push("SEP-45 endpoint is outside the allowlisted anchor origins and was ignored");
  const contractId = toml.WEB_AUTH_CONTRACT_ID && StrKey.isValidContract(toml.WEB_AUTH_CONTRACT_ID) ? toml.WEB_AUTH_CONTRACT_ID : undefined;
  const signingKey = toml.SIGNING_KEY && StrKey.isValidEd25519PublicKey(toml.SIGNING_KEY) ? toml.SIGNING_KEY : undefined;
  if (!signingKey) warnings.push("No valid SIGNING_KEY in stellar.toml: challenges cannot be verified");

  const parsedInfo = info === undefined ? undefined : InfoSchema.safeParse(info);
  if (info !== undefined && !parsedInfo?.success) warnings.push("SEP-24 /info response was malformed");

  // ---- per-capability evidence. A URL in stellar.toml is only ever "inconclusive"; confirmation needs an exercised endpoint.
  const sep24Evidence: CapabilityEvidence =
    probes.sep24 ??
    (!rawSep24 ? { status: "not_advertised", detail: "stellar.toml has no TRANSFER_SERVER_SEP0024" }
      : !transferServer ? { status: "invalid_response", detail: "TRANSFER_SERVER_SEP0024 is outside the allowlisted anchor origins" }
      : parsedInfo?.success ? { status: "confirmed", detail: "SEP-24 /info returned a valid response" }
      : info !== undefined ? { status: "invalid_response", detail: "SEP-24 /info response was malformed" }
      : { status: "inconclusive", detail: "SEP-24 endpoint is advertised but /info was not queried" });
  const sep10Evidence: CapabilityEvidence =
    probes.sep10 ?? (!rawSep10 ? { status: "not_advertised", detail: "stellar.toml has no WEB_AUTH_ENDPOINT" }
      : !sep10 ? { status: "invalid_response", detail: "WEB_AUTH_ENDPOINT is outside the allowlisted anchor origins" }
      : { status: "inconclusive", detail: "SEP-10 endpoint is advertised but no challenge was requested" });
  const sep45Evidence: CapabilityEvidence =
    probes.sep45 ?? (!rawSep45 || !toml.WEB_AUTH_CONTRACT_ID ? { status: "not_advertised", detail: "stellar.toml needs both WEB_AUTH_FOR_CONTRACTS_ENDPOINT and WEB_AUTH_CONTRACT_ID" }
      : !sep45 ? { status: "invalid_response", detail: "WEB_AUTH_FOR_CONTRACTS_ENDPOINT is outside the allowlisted anchor origins" }
      : !contractId ? { status: "invalid_response", detail: "WEB_AUTH_CONTRACT_ID is not a valid contract address" }
      : { status: "inconclusive", detail: "SEP-45 endpoint is advertised but no challenge was requested" });

  const assets: AssetCapability[] = anchor.assets.map((a: AssetRef) => {
    const t = (toml.CURRENCIES ?? []).find((c) => c.code === a.code);
    const inToml: Tri = !toml.CURRENCIES ? "unknown" : t ? (t.issuer === a.issuer ? "yes" : "no") : "no";
    if (inToml === "no") warnings.push(`Configured asset ${a.code} does not match stellar.toml (code missing or issuer differs)`);
    const w = parsedInfo?.success ? parsedInfo.data.withdraw?.[a.code] : undefined;
    const withdrawEnabled: Tri = !parsedInfo?.success ? "unknown" : w ? (w.enabled ? "yes" : "no") : "no";
    return {
      ...a, configured: true, inToml, withdrawEnabled,
      ...(w ? { limits: { min: w.min_amount, max: w.max_amount }, fees: { fixed: w.fee_fixed, percent: w.fee_percent, minimum: w.fee_minimum } } : {}),
    };
  });

  const name = typeof toml.DOCUMENTATION?.ORG_NAME === "string" ? toml.DOCUMENTATION.ORG_NAME.slice(0, 80) : anchor.homeDomain;
  return {
    anchorId: anchor.id, displayName: name, homeDomain: anchor.homeDomain, checkedAt: now.toISOString(),
    network, signingKey,
    toml: { status: "confirmed", detail: "stellar.toml was fetched and parsed" },
    sep24: { supported: triOf(sep24Evidence), transferServer, evidence: sep24Evidence },
    auth: {
      sep10: { supported: triOf(sep10Evidence), endpoint: sep10, evidence: sep10Evidence },
      sep45: { supported: triOf(sep45Evidence), endpoint: sep45, contractId, evidence: sep45Evidence },
    },
    assets, warnings,
  };
}

// ------------------------------------------------------------------------------------------------ live probes
function failureEvidence(e: unknown, what: string): CapabilityEvidence {
  if (e instanceof GangwayError && e.code === "ANCHOR_UNREACHABLE") {
    const d = (e.details ?? {}) as { failureKind?: string; causeCode?: string; causeMessage?: string; hint?: string };
    return { status: "network_failure", detail: `${what}: ${e.message}`, failure: { kind: d.failureKind ?? "unknown", code: d.causeCode, message: d.causeMessage, hint: d.hint } };
  }
  if (e instanceof GangwayError) return { status: "invalid_response", detail: `${what}: ${e.message}` };
  return { status: "network_failure", detail: `${what}: unexpected error`, failure: { kind: "unknown" } };
}

const SEP45_PROBE_ACCOUNT = StrKey.encodeContract(Buffer.alloc(32, 0x5a)); // syntactically valid C address, owned by nobody
const sep10ProbeAccount = () => Keypair.random().publicKey();

async function probeSep24Info(http: AnchorHttp, transfer: string): Promise<{ info?: unknown; evidence: CapabilityEvidence }> {
  let r;
  try { r = await http.get(`${transfer}/info`); } catch (e) { return { evidence: failureEvidence(e, "SEP-24 /info") }; }
  if (r.status !== 200) return { evidence: { status: "http_failure", httpStatus: r.status, detail: `SEP-24 /info returned HTTP ${r.status}${r.json ? `: ${safeAnchorError(r.json)}` : ""}` } };
  if (!r.parsed || typeof r.json !== "object" || r.json === null || Array.isArray(r.json))
    return { evidence: { status: "invalid_response", httpStatus: 200, detail: "SEP-24 /info returned HTTP 200 but the body was not a JSON object" } };
  const p = InfoSchema.safeParse(r.json);
  if (!p.success) return { info: r.json, evidence: { status: "invalid_response", httpStatus: 200, detail: "SEP-24 /info body did not match the SEP-24 schema" } };
  return { info: r.json, evidence: { status: "confirmed", httpStatus: 200, detail: "SEP-24 /info returned a valid response" } };
}

/** Requests a challenge for a throw-away account and fully validates it. Proves the endpoint issues spec-valid, correctly signed challenges. */
async function probeSep45(http: AnchorHttp, anchor: AnchorConfig, endpoint: string, contractId: string, signingKey: string | undefined): Promise<CapabilityEvidence> {
  if (!signingKey) return { status: "inconclusive", detail: "stellar.toml has no valid SIGNING_KEY, so a challenge could not be verified" };
  let r;
  try { r = await http.get(`${endpoint}?account=${encodeURIComponent(SEP45_PROBE_ACCOUNT)}&home_domain=${encodeURIComponent(anchor.homeDomain)}`); }
  catch (e) { return failureEvidence(e, "SEP-45 challenge"); }
  if (r.status !== 200) return { status: "http_failure", httpStatus: r.status, detail: `SEP-45 challenge request returned HTTP ${r.status}: ${safeAnchorError(r.json)}. A probe account that does not exist on-chain may be refused; the real wallet's attempt is the definitive test.` };
  const entries = (r.json as { authorization_entries?: unknown } | undefined)?.authorization_entries;
  if (typeof entries !== "string") return { status: "invalid_response", httpStatus: 200, detail: "SEP-45 response had no authorization_entries string" };
  try {
    validateSep45Challenge(entries, { clientAccount: SEP45_PROBE_ACCOUNT, homeDomain: anchor.homeDomain, webAuthDomain: new URL(endpoint).host, webAuthContractId: contractId, serverSigningKey: signingKey, networkPassphrase: TESTNET_PASSPHRASE, checkServerSignature: true });
  } catch (e) { return { status: "invalid_response", httpStatus: 200, detail: `SEP-45 challenge failed validation: ${e instanceof Error ? e.message : "unknown"}` }; }
  return { status: "confirmed", httpStatus: 200, detail: "A spec-valid, correctly server-signed SEP-45 challenge was issued. Token exchange is only exercised by a real wallet signing." };
}

async function probeSep10(http: AnchorHttp, anchor: AnchorConfig, endpoint: string, signingKey: string | undefined): Promise<CapabilityEvidence> {
  if (!signingKey) return { status: "inconclusive", detail: "stellar.toml has no valid SIGNING_KEY, so a challenge could not be verified" };
  const account = sep10ProbeAccount();
  let r;
  try { r = await http.get(`${endpoint}?account=${encodeURIComponent(account)}&home_domain=${encodeURIComponent(anchor.homeDomain)}`); }
  catch (e) { return failureEvidence(e, "SEP-10 challenge"); }
  if (r.status !== 200) return { status: "http_failure", httpStatus: r.status, detail: `SEP-10 challenge request returned HTTP ${r.status}: ${safeAnchorError(r.json)}` };
  const tx = (r.json as { transaction?: unknown } | undefined)?.transaction;
  if (typeof tx !== "string") return { status: "invalid_response", httpStatus: 200, detail: "SEP-10 response had no transaction string" };
  try { validateSep10Challenge(tx, { clientAccount: account, homeDomain: anchor.homeDomain, webAuthDomain: new URL(endpoint).host, serverSigningKey: signingKey, networkPassphrase: TESTNET_PASSPHRASE }); }
  catch (e) { return { status: "invalid_response", httpStatus: 200, detail: `SEP-10 challenge failed validation: ${e instanceof Error ? e.message : "unknown"}` }; }
  return { status: "confirmed", httpStatus: 200, detail: "A valid, correctly server-signed SEP-10 challenge was issued." };
}

export interface DiscoverOptions { /** Also exercise SEP-10 (needed only for classic-account helper scripts). Default false. */ probeSep10?: boolean }

/**
 * Fetches stellar.toml (throws a GangwayError with the real cause if that is impossible), then EXERCISES each advertised
 * endpoint. Sub-probe failures never throw: they are reported per capability so the caller sees exactly which step failed.
 */
export async function discoverCapabilities(anchor: AnchorConfig, fetchImpl?: typeof fetch, opts: DiscoverOptions = {}): Promise<{ capabilities: AnchorCapabilities; toml: StellarToml }> {
  const http = new AnchorHttp(anchor, fetchImpl);
  const toml = await fetchStellarToml(http, anchor.homeDomain);
  const origins = anchor.allowedOrigins;
  const transfer = endpointOk(toml.TRANSFER_SERVER_SEP0024, origins);
  const sep45Ep = endpointOk(toml.WEB_AUTH_FOR_CONTRACTS_ENDPOINT, origins);
  const sep10Ep = endpointOk(toml.WEB_AUTH_ENDPOINT, origins);
  const contractId = toml.WEB_AUTH_CONTRACT_ID && StrKey.isValidContract(toml.WEB_AUTH_CONTRACT_ID) ? toml.WEB_AUTH_CONTRACT_ID : undefined;
  const signingKey = toml.SIGNING_KEY && StrKey.isValidEd25519PublicKey(toml.SIGNING_KEY) ? toml.SIGNING_KEY : undefined;

  const [sep24, sep45, sep10] = await Promise.all([
    transfer ? probeSep24Info(http, transfer) : Promise.resolve(undefined),
    sep45Ep && contractId ? probeSep45(http, anchor, sep45Ep, contractId, signingKey) : Promise.resolve(undefined),
    opts.probeSep10 && sep10Ep ? probeSep10(http, anchor, sep10Ep, signingKey) : Promise.resolve(undefined),
  ]);
  const probes: Probes = { sep24: sep24?.evidence, sep45, sep10 };
  return { capabilities: normalizeCapabilities(anchor, toml, sep24?.info, new Date(), probes), toml };
}

/**
 * Throws unless every capability needed for a relay withdrawal of `asset` is positively verified.
 *
 * SEP-24 and the asset must be `confirmed`. For authentication we require the endpoint to be advertised and not
 * positively unsupported; the caller must already hold a token the anchor issued (the authentication itself is the
 * strongest proof, and a probe with a throw-away account can legitimately be refused by some anchors).
 */
export function requireWithdrawalCapabilities(c: AnchorCapabilities, asset: AssetRef, authMethod: "sep10" | "sep45"): void {
  if (c.network !== "yes") throw new GangwayError("CAPABILITY_UNSUPPORTED", "Anchor network is not verified as testnet");
  if (c.sep24.supported !== "yes") throw new GangwayError("CAPABILITY_UNKNOWN", `SEP-24 support could not be verified: ${c.sep24.evidence.detail}`);
  const auth = c.auth[authMethod];
  if (auth.supported === "no") throw new GangwayError("CAPABILITY_UNSUPPORTED", `${authMethod.toUpperCase()} authentication is not supported by this anchor`);
  if (!auth.endpoint || (authMethod === "sep45" && !c.auth.sep45.contractId))
    throw new GangwayError("CAPABILITY_UNKNOWN", `${authMethod.toUpperCase()} authentication is not advertised by this anchor: ${auth.evidence.detail}`);
  const a = c.assets.find((x) => x.code === asset.code && x.issuer === asset.issuer);
  if (!a) throw new GangwayError("ASSET_NOT_ALLOWED", "Asset is not configured for this anchor");
  if (a.inToml !== "yes") throw new GangwayError("CAPABILITY_UNSUPPORTED", "Asset is not confirmed in the anchor's stellar.toml");
  if (a.withdrawEnabled !== "yes") throw new GangwayError("CAPABILITY_UNSUPPORTED", "Anchor does not report withdrawals enabled for this asset");
}
