import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { Keypair } from "@stellar/stellar-sdk";
import { tuneNetwork } from "../../src/server/network/tuning";
import { loadEnv } from "../../src/server/config/environment";
import { loadAnchors, type AnchorConfig } from "../../src/server/config/anchors";

tuneNetwork();
export const EVIDENCE_DIR = "scripts/testnet/evidence";

export function env() {
  try { return loadEnv(); } catch (e) {
    console.error(`\nEnvironment problem: ${(e as Error).message}\nRun \`npm run setup\` and edit .env.local. (Scripts load it via --env-file.)\n`);
    process.exit(2);
  }
}
export function anchor(id?: string): AnchorConfig {
  env();
  const all = loadAnchors();
  const a = id ? all.find((x) => x.id === id) : all[0];
  if (!a) { console.error("Unknown anchor id"); process.exit(2); }
  return a;
}
export function saveEvidence(name: string, data: unknown): string {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const path = `${EVIDENCE_DIR}/${name}.json`;
  writeFileSync(path, JSON.stringify(data, null, 2));
  return path;
}
/** Local testnet-only helper key for the testnet scripts. Stored in a gitignored file; never read by the app/server. */
export function funder(): Keypair {
  const path = `${EVIDENCE_DIR}/funder.local.json`;
  if (existsSync(path)) return Keypair.fromSecret(JSON.parse(readFileSync(path, "utf8")).secret);
  const kp = Keypair.random();
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(path, JSON.stringify({ note: "TESTNET ONLY helper key for testnet scripts. Never use on mainnet.", public: kp.publicKey(), secret: kp.secret() }, null, 2), { mode: 0o600 });
  console.log(`Created testnet helper key ${kp.publicKey()} (stored in ${path}, gitignored)`);
  return kp;
}
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined;
}
export const flag = (name: string) => process.argv.includes(`--${name}`);
