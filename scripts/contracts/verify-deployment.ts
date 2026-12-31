/**
 * Read-only. Needs no keys. Proves, from the live network, that every contract Gangway depends on exists.
 *
 *   npm run contracts:verify
 *   npm run contracts:verify -- --wallet C...      (also checks a smart wallet you created in the app)
 *
 * Writes deployments/testnet.verified.json (public information only) and exits non-zero if anything failed.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { rpc } from "@stellar/stellar-sdk";
import { tuneNetwork } from "../../src/server/network/tuning";
import { loadEnv } from "../../src/server/config/environment";
import { loadAnchors } from "../../src/server/config/anchors";
import { readPublicConfig } from "../../src/client/config";
import {
  checkAccountWasm, checkAssetSac, checkNativeSac, checkWallet, checkWebauthnVerifier, rpcLedgerReader, summarize, type CheckResult,
} from "../../src/server/stellar/deployment-check";

tuneNetwork();

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const ICON = { pass: "PASS", warn: "WARN", fail: "FAIL" } as const;

function fatal(msg: string): never { console.error(`\n${msg}\n`); process.exit(2); }

let env: ReturnType<typeof loadEnv>;
let pub: ReturnType<typeof readPublicConfig>;
let anchors: ReturnType<typeof loadAnchors>;
try { env = loadEnv(); pub = readPublicConfig(); anchors = loadAnchors(); } catch (e) {
  fatal(`Environment problem: ${(e as Error).message}\nRun \`npm run setup\` (creates .env.local) and re-run.`);
}

const server = new rpc.Server(env.STELLAR_SOROBAN_RPC_URL);
const reader = rpcLedgerReader(server);
const results: CheckResult[] = [];
const add = (r: CheckResult) => { results.push(r); console.log(`${ICON[r.status]}  ${r.label}\n      ${r.detail}${r.fix ? `\n      Fix: ${r.fix}` : ""}`); };

async function reachable(label: string, url: string, id: string): Promise<void> {
  try {
    const res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(10_000) });
    add({ id, label, status: res.status < 500 ? "pass" : "warn", detail: `${url} answered HTTP ${res.status}.` });
  } catch (e) {
    add({ id, label, status: "warn", detail: `${url} is not reachable from this machine (${(e as Error).message}).`, fix: "Check your internet connection, VPN or firewall." });
  }
}

console.log(`\nGangway contract verification\nRPC: ${env.STELLAR_SOROBAN_RPC_URL}\n`);

let latestLedger = 0; let protocol: string | number = "unknown"; let rpcVersion = "unknown";
try {
  const health = await server.getHealth();
  const net = await server.getNetwork();
  latestLedger = health.latestLedger; protocol = net.protocolVersion;
  try { rpcVersion = (await server.getVersionInfo()).version; } catch { /* older RPC */ }
  if (net.passphrase !== env.STELLAR_NETWORK_PASSPHRASE) {
    add({ id: "rpc", label: "RPC is on Stellar Testnet", status: "fail", detail: `RPC reports "${net.passphrase}".`, fix: "Point STELLAR_SOROBAN_RPC_URL at a testnet endpoint." });
  } else {
    add({ id: "rpc", label: "RPC is on Stellar Testnet", status: "pass", detail: `Healthy at ledger ${latestLedger}, protocol ${protocol}, RPC ${rpcVersion}.` });
  }
} catch (e) {
  add({ id: "rpc", label: "RPC is on Stellar Testnet", status: "fail", detail: `Could not reach the RPC: ${(e as Error).message}`, fix: "Run `npm run testnet:diagnose` to see which network layer is failing." });
  writeEvidence();
  process.exit(1);
}

try {
  add(await checkAccountWasm(reader, pub.accountWasmHash));
  add(await checkWebauthnVerifier(reader, pub.webauthnVerifier));
  add(await checkNativeSac(reader, pub.nativeSac, env.STELLAR_NETWORK_PASSPHRASE));
  for (const a of anchors) for (const asset of a.assets) add(await checkAssetSac(reader, asset, env.STELLAR_NETWORK_PASSPHRASE));
  const wallet = arg("wallet");
  if (wallet) add(await checkWallet(reader, wallet, [pub.accountWasmHash]));
} catch (e) {
  add({ id: "ledger-read", label: "Ledger reads succeeded", status: "fail", detail: (e as Error).message });
}
await reachable("Friendbot is reachable", env.FRIENDBOT_URL, "friendbot");

function writeEvidence(): void {
  const s = summarize(results);
  mkdirSync("deployments", { recursive: true });
  writeFileSync("deployments/testnet.verified.json", JSON.stringify({
    generatedAt: new Date().toISOString(), network: env.STELLAR_NETWORK, rpcUrl: env.STELLAR_SOROBAN_RPC_URL,
    rpcVersion, protocolVersion: protocol, latestLedger, summary: s, results,
  }, null, 2));
  console.log(`\n${s.passed} passed, ${s.warnings} warnings, ${s.failed} failed.  Evidence: deployments/testnet.verified.json`);
  if (!s.ok) console.log("Not ready. Fix the FAIL items above (each has a Fix line), re-run, and send me the output.");
  else console.log("Everything Gangway needs is on-chain." + (s.warnings ? " Review the warnings." : ""));
}
writeEvidence();
process.exit(summarize(results).ok ? 0 : 1);
