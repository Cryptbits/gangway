/** What does the anchor ACTUALLY advertise, and which of it did we actually confirm? Writes scripts/testnet/evidence/01-discover.json. */
import { discoverCapabilities, type CapabilityEvidence } from "../../src/server/anchors/capability-discovery";
import { anchor, saveEvidence } from "./lib";

const a = anchor();
const mark: Record<string, string> = { confirmed: "PASS", unsupported: "NO  ", not_advertised: "N/A ", network_failure: "NET ", http_failure: "HTTP", invalid_response: "BAD ", inconclusive: "??? " };
const line = (label: string, e: CapabilityEvidence) => console.log(`  [${mark[e.status] ?? e.status}] ${label.padEnd(30)} ${e.status}${e.httpStatus ? ` (HTTP ${e.httpStatus})` : ""}\n         ${e.detail}${e.failure?.hint ? `\n         hint: ${e.failure.hint}` : ""}`);

console.log(`Discovering ${a.id} (${a.homeDomain})\nallowed origins: ${a.allowedOrigins.join(", ")}\n`);
let result;
try { result = await discoverCapabilities(a, undefined, { probeSep10: true }); }
catch (err) {
  const g = err as { code?: string; message: string; details?: Record<string, unknown> };
  console.error(`FAILED before any capability could be assessed: ${g.code} - ${g.message}`);
  if (g.details) { console.error(JSON.stringify(g.details, null, 2)); }
  console.error("\nRun `npm run testnet:diagnose` to compare each network layer against curl.");
  saveEvidence("01-discover", { ok: false, code: g.code, message: g.message, details: g.details });
  process.exit(1);
}
const { capabilities: c, toml } = result;
console.log("Capability evidence (PASS = endpoint exercised and response validated; a URL in stellar.toml alone is never PASS):");
line("stellar.toml", c.toml);
line("SEP-24 transfer server /info", c.sep24.evidence);
line("SEP-45 contract-account auth", c.auth.sep45.evidence);
line("SEP-10 classic-account auth", c.auth.sep10.evidence);
console.log(`\n  network passphrase is testnet: ${c.network}   signing key: ${c.signingKey ?? "MISSING"}`);
if (c.auth.sep45.contractId) console.log(`  web-auth contract: ${c.auth.sep45.contractId}`);
console.log("\nAssets:");
for (const x of c.assets) console.log(`  ${x.code}:${x.issuer.slice(0, 6)}…  in stellar.toml: ${x.inToml}   withdraw enabled: ${x.withdrawEnabled}${x.limits ? `   limits: ${JSON.stringify(x.limits)}` : ""}`);
if (c.warnings.length) console.log("\nWarnings:\n" + c.warnings.map((w) => `  - ${w}`).join("\n"));
console.log(`\nEvidence written to ${saveEvidence("01-discover", { ok: true, capabilities: c, tomlSubset: { ...toml, CURRENCIES: toml.CURRENCIES } })}`);

const sepOk = c.sep24.supported === "yes" && c.assets.every((x) => x.inToml === "yes" && x.withdrawEnabled === "yes");
console.log(`\nVerdict: SEP-24 withdrawal path is ${sepOk ? "CONFIRMED" : "NOT confirmed"}; SEP-45 is ${c.auth.sep45.supported === "yes" ? "CONFIRMED (challenge issued and verified)" : `not confirmed (${c.auth.sep45.evidence.status}) - the real wallet login is the definitive test`}.`);
process.exit(sepOk ? 0 : 1);
