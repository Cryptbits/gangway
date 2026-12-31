/**
 * Deploys the Stellar Asset Contract (SAC) for every anchor asset in .env.local that does not have one yet.
 *
 * YOU run this, on YOUR machine. Signing is done by your own `stellar` CLI identity (its keystore holds the key).
 * This script never asks for, reads, prints or stores a secret key or seed phrase.
 *
 *   npm run contracts:deploy-sac -- --dry-run                       (shows the plan; touches nothing)
 *   npm run contracts:deploy-sac -- --source <identity-name>        (deploys whatever is missing)
 *
 * Why this contract: the smart wallet can only hold and move an anchor asset (e.g. SRT) through that asset's SAC.
 * Anyone can deploy it; it needs no issuer authority. The contract ID is computed from the asset, so it is also
 * checked against what the CLI reports. A computed ID is never treated as proof: success means the instance was read
 * back from the ledger.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Asset, rpc } from "@stellar/stellar-sdk";
import { tuneNetwork } from "../../src/server/network/tuning";
import { loadEnv } from "../../src/server/config/environment";
import { loadAnchors } from "../../src/server/config/anchors";
import { readContractInstance, rpcLedgerReader } from "../../src/server/stellar/deployment-check";

tuneNetwork();
const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const dryRun = process.argv.includes("--dry-run");
const source = arg("source");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function fatal(m: string, code = 2): never { console.error(`\n${m}\n`); process.exit(code); }

let env: ReturnType<typeof loadEnv>; let anchors: ReturnType<typeof loadAnchors>;
try { env = loadEnv(); anchors = loadAnchors(); } catch (e) { fatal(`Environment problem: ${(e as Error).message}\nRun \`npm run setup\` first.`); }

const server = new rpc.Server(env.STELLAR_SOROBAN_RPC_URL);
const reader = rpcLedgerReader(server);
const assets = [...new Map(anchors.flatMap((a) => a.assets).map((a) => [`${a.code}:${a.issuer}`, a])).values()];
const plan = await Promise.all(assets.map(async (a) => {
  const contractId = new Asset(a.code, a.issuer).contractId(env.STELLAR_NETWORK_PASSPHRASE);
  const info = await readContractInstance(reader, contractId).catch((e: Error) => fatal(`Could not read the ledger: ${e.message}\nRun \`npm run testnet:diagnose\`.`, 1));
  return { ...a, contractId, deployed: info.exists && info.kind === "stellar_asset" };
}));

console.log("\nAsset contracts Gangway needs:");
for (const p of plan) console.log(`  ${p.code}:${p.issuer}\n    contract ${p.contractId}  ->  ${p.deployed ? "already deployed on-chain" : "NOT deployed yet"}`);
const todo = plan.filter((p) => !p.deployed);
if (todo.length === 0) { console.log("\nNothing to deploy. Run `npm run contracts:verify` to record the evidence.\n"); process.exit(0); }
if (dryRun) {
  console.log(`\nDry run. Would run, for each missing asset:\n  stellar contract asset deploy --asset <CODE:ISSUER> --source-account ${source ?? "<identity>"} --network testnet\n`);
  process.exit(0);
}
if (!source) fatal("Missing --source <identity>. Create one (the key stays in your CLI keystore):\n  stellar keys generate gangway-deployer --network testnet --fund\nthen re-run with: -- --source gangway-deployer");

const cli = (args: string[]) => spawnSync("stellar", args, { encoding: "utf8" });
const ver = cli(["--version"]);
if (ver.error || ver.status !== 0) fatal("The `stellar` CLI was not found on your PATH. Install it from https://developers.stellar.org/docs/tools/cli/install-cli and re-run.", 3);
console.log(`\nUsing ${ver.stdout.split("\n")[0]}`);

const addr = cli(["keys", "address", source]);
if (addr.status !== 0) fatal(`The CLI has no identity named "${source}".\nCreate it: stellar keys generate ${source} --network testnet --fund`, 3);
const payer = addr.stdout.trim();
try { await server.getAccount(payer); } catch { fatal(`Deployer ${payer} is not funded on testnet.\nFund it: stellar keys fund ${source} --network testnet`, 3); }
console.log(`Deployer account: ${payer} (funded)`);

// The CLI renamed --source to --source-account; support both without guessing.
const help = cli(["contract", "asset", "deploy", "--help"]);
const sourceFlag = `${help.stdout}${help.stderr}`.includes("--source-account") ? "--source-account" : "--source";

const outFile = "deployments/testnet.sac.json";
const evidence: Record<string, unknown> = existsSync(outFile) ? JSON.parse(readFileSync(outFile, "utf8")) as Record<string, unknown> : {};
let failed = false;

for (const p of todo) {
  console.log(`\nDeploying ${p.code} contract ${p.contractId} ...`);
  const run = spawnSync("stellar", ["contract", "asset", "deploy", "--asset", `${p.code}:${p.issuer}`, sourceFlag, source, "--network", "testnet"], { encoding: "utf8" });
  const output = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
  process.stdout.write(output);
  if (run.status !== 0) { console.error(`\nThe CLI failed (exit ${run.status}). Output is above. Send it to me.`); failed = true; continue; }

  const reported = output.match(/\bC[A-Z2-7]{55}\b/g)?.pop();
  if (reported && reported !== p.contractId) { console.error(`\nMISMATCH: CLI reported ${reported}, expected ${p.contractId}. Not recording as success.`); failed = true; continue; }
  const txHash = output.match(/\b[0-9a-f]{64}\b/gi)?.pop()?.toLowerCase() ?? null;

  // Success is only what the ledger says.
  let seen = false;
  for (let i = 0; i < 30 && !seen; i++) { const info = await readContractInstance(reader, p.contractId); seen = info.exists && info.kind === "stellar_asset"; if (!seen) await sleep(2000); }
  let txStatus: string | null = null; let ledger: number | null = null;
  if (txHash) { try { const t = await server.getTransaction(txHash); txStatus = t.status; ledger = "ledger" in t ? (t.ledger as number) : null; } catch { /* leave null */ } }
  if (!seen) { console.error(`\nThe CLI finished but ${p.contractId} is not visible on the ledger yet. Re-run \`npm run contracts:verify\` in a minute.`); failed = true; continue; }

  evidence[`${p.code}:${p.issuer}`] = {
    contractId: p.contractId, deployer: payer, txHash, txStatus, ledger, verifiedOnLedgerAt: new Date().toISOString(),
    explorer: txHash ? `${env.STELLAR_EXPLORER_BASE_URL}/tx/${txHash}` : null, contractExplorer: `${env.STELLAR_EXPLORER_BASE_URL}/contract/${p.contractId}`,
  };
  console.log(`\nVERIFIED on-chain: ${p.contractId}${txHash ? `\nTransaction: ${env.STELLAR_EXPLORER_BASE_URL}/tx/${txHash} (${txStatus ?? "status unknown"})` : "\n(Transaction hash was not in the CLI output; the contract itself is confirmed.)"}`);
}

mkdirSync("deployments", { recursive: true });
writeFileSync(outFile, JSON.stringify(evidence, null, 2));
console.log(`\nEvidence written to ${outFile}. Next: npm run contracts:verify`);
process.exit(failed ? 1 : 0);
