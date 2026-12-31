/**
 * Why does `curl` work but Node fail? Walks every network layer FROM THIS NODE PROCESS and reports the first one that breaks:
 *   environment -> DNS -> TCP+TLS (per IP family, certificate verified) -> HTTP via fetch (same options Gangway uses) -> Gangway's own parser.
 * Read-only. Never disables certificate verification. Writes scripts/testnet/evidence/00-diagnose.json.
 */
import dns from "node:dns/promises";
import tls from "node:tls";
import { classifyNetworkError } from "../../src/server/security/allowlisted-fetch";
import { remediationHint } from "../../src/server/anchors/anchor-client";
import { discoverCapabilities } from "../../src/server/anchors/capability-discovery";
import { anchor, env, saveEvidence } from "./lib";

const e = env(); const a = anchor();
const redact = (v?: string) => (v ? v.replace(/\/\/[^@/]*@/, "//***@") : undefined);
const ms = (t: number) => `${Date.now() - t}ms`;
const report: Record<string, unknown> = {};
const verdicts: string[] = [];

console.log("== 1. Environment (names/hosts only, credentials redacted)");
const environment = {
  node: process.version, platform: `${process.platform}/${process.arch}`,
  HTTPS_PROXY: redact(process.env.HTTPS_PROXY ?? process.env.https_proxy), HTTP_PROXY: redact(process.env.HTTP_PROXY ?? process.env.http_proxy),
  NO_PROXY: process.env.NO_PROXY ?? process.env.no_proxy, NODE_USE_ENV_PROXY: process.env.NODE_USE_ENV_PROXY,
  NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS, NODE_OPTIONS: process.env.NODE_OPTIONS, NODE_TLS_REJECT_UNAUTHORIZED: process.env.NODE_TLS_REJECT_UNAUTHORIZED,
};
console.log(environment); report.environment = environment;
if (environment.HTTPS_PROXY && environment.NODE_USE_ENV_PROXY !== "1")
  verdicts.push("A proxy is configured (curl uses it) but Node's fetch ignores it. Try: NODE_USE_ENV_PROXY=1 npm run testnet:diagnose  (Node 22.21+/24+).");
if (environment.NODE_TLS_REJECT_UNAUTHORIZED === "0") verdicts.push("NODE_TLS_REJECT_UNAUTHORIZED=0 is set. That disables certificate checks; remove it. Gangway does not rely on it.");

const hosts = [
  { label: "anchor", host: a.homeDomain, url: `https://${a.homeDomain}/.well-known/stellar.toml` },
  { label: "horizon", host: new URL(e.STELLAR_HORIZON_URL).host, url: e.STELLAR_HORIZON_URL },
  { label: "soroban-rpc", host: new URL(e.STELLAR_SOROBAN_RPC_URL).host, url: e.STELLAR_SOROBAN_RPC_URL },
  { label: "friendbot", host: new URL(e.FRIENDBOT_URL).host, url: e.FRIENDBOT_URL },
];

async function tlsProbe(host: string, address: string, family: 4 | 6) {
  const t = Date.now();
  return new Promise<Record<string, unknown>>((resolve) => {
    const s = tls.connect({ host: address, port: 443, servername: host, timeout: 8000, rejectUnauthorized: true }, () => {
      const c = s.getPeerCertificate();
      resolve({ family, address, ok: s.authorized, authorizationError: s.authorizationError ? String(s.authorizationError) : undefined, protocol: s.getProtocol(), issuer: c?.issuer?.O ?? c?.issuer?.CN, subject: c?.subject?.CN, took: ms(t) });
      s.end();
    });
    s.on("timeout", () => { resolve({ family, address, ok: false, error: "TIMEOUT connecting", took: ms(t) }); s.destroy(); });
    s.on("error", (err: NodeJS.ErrnoException) => resolve({ family, address, ok: false, error: err.code ?? err.message, authorizationError: s.authorizationError ? String(s.authorizationError) : undefined, took: ms(t) }));
  });
}

for (const h of hosts) {
  console.log(`\n== ${h.label}: ${h.host}`);
  const r: Record<string, unknown> = {}; report[h.label] = r;

  let addrs: { address: string; family: number }[];
  const t0 = Date.now();
  try { addrs = await dns.lookup(h.host, { all: true }); r.dns = { ok: true, addresses: addrs, took: ms(t0) }; console.log("  DNS   ok ", addrs.map((x) => `${x.address}(v${x.family})`).join(", "), ms(t0)); }
  catch (err) { r.dns = { ok: false, code: (err as NodeJS.ErrnoException).code }; console.log("  DNS   FAIL", (err as NodeJS.ErrnoException).code); verdicts.push(`[${h.label}] DNS lookup failed in Node (${(err as NodeJS.ErrnoException).code}).`); continue; }

  const probes = [];
  for (const fam of [4, 6] as const) { const ad = addrs.find((x) => x.family === fam); if (ad) probes.push(await tlsProbe(h.host, ad.address, fam)); }
  r.tls = probes;
  for (const p of probes) console.log(`  TLS   ${p.ok ? "ok  " : "FAIL"} v${p.family} ${p.address} ${p.error ?? ""} ${p.authorizationError ?? ""} ${p.issuer ? `issuer=${p.issuer}` : ""} ${p.took}`);
  if (probes.length && probes.every((p) => !p.ok)) {
    const why = String(probes[0]!.authorizationError ?? probes[0]!.error);
    verdicts.push(`[${h.label}] TLS handshake fails from Node (${why}). ${remediationHint(/CERT|SELF|ISSUER|VERIFY/i.test(why) ? "tls" : "connection", why)}`);
  } else if (probes.some((p) => !p.ok)) verdicts.push(`[${h.label}] One IP family fails while the other works (${probes.filter((p) => !p.ok).map((p) => `v${p.family}`).join(",")}). Try NODE_OPTIONS=--dns-result-order=ipv4first.`);

  const t1 = Date.now();
  try {
    const res = await fetch(h.url, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { accept: "text/plain, */*" } });
    const body = await res.text();
    r.fetch = { ok: true, status: res.status, location: res.headers.get("location") ?? undefined, contentType: res.headers.get("content-type"), bytes: body.length, took: ms(t1) };
    console.log(`  FETCH ok   HTTP ${res.status} ${res.headers.get("location") ? `-> ${res.headers.get("location")}` : ""} ${res.headers.get("content-type") ?? ""} ${body.length}B ${ms(t1)}`);
    if (res.status >= 300 && res.status < 400) verdicts.push(`[${h.label}] ${h.url} answers with a redirect to ${res.headers.get("location")}. If that origin is legitimate, add it to ANCHOR_*_EXTRA_ORIGINS.`);
  } catch (err) {
    const c = classifyNetworkError(err); r.fetch = { ok: false, ...c, took: ms(t1) };
    console.log(`  FETCH FAIL kind=${c.kind} code=${c.causeCode ?? "-"} ${c.causeMessage ?? ""}`);
    verdicts.push(`[${h.label}] fetch failed (${c.kind}${c.causeCode ? `: ${c.causeCode}` : ""}). ${remediationHint(c.kind, c.causeCode)}`);
  }
}

console.log("\n== Gangway's own discovery path (allowlist + toml parser + SEP-24 /info + SEP-45 challenge probe)");
try {
  const { capabilities: c } = await discoverCapabilities(a);
  report.gangway = { ok: true, toml: c.toml, sep24: c.sep24.evidence, sep45: c.auth.sep45.evidence };
  console.log(`  toml  ${c.toml.status}\n  sep24 ${c.sep24.evidence.status}  ${c.sep24.evidence.detail}\n  sep45 ${c.auth.sep45.evidence.status}  ${c.auth.sep45.evidence.detail}`);
} catch (err) {
  const g = err as { code?: string; message: string; details?: unknown };
  report.gangway = { ok: false, code: g.code, message: g.message, details: g.details };
  console.log("  FAIL", g.code, g.message, g.details ?? "");
  verdicts.push(`Gangway discovery failed: ${g.code} ${g.message}`);
}

console.log("\n== Verdict");
if (verdicts.length === 0) console.log("  Every layer works from this Node process. If `npm run dev` still fails, restart it so it picks up the same environment.");
for (const v of verdicts) console.log("  -", v);
report.verdicts = verdicts;
console.log(`\nEvidence written to ${saveEvidence("00-diagnose", report)}`);
process.exit(verdicts.length ? 1 : 0);
