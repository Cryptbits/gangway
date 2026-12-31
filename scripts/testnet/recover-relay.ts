/**
 * Command-line recovery of a relay using the exported vault file + your recovery code. Server is not involved.
 * Inspect:  npm run testnet:recover -- --vault relay-vault.json --asset CODE:ISSUER
 * Sweep:    npm run testnet:recover -- --vault relay-vault.json --asset CODE:ISSUER --wallet C... --sweep
 * The recovery code is read from the RECOVERY_CODE env var or prompted on stdin. Nothing is printed except public data.
 */
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { arg, env, flag, saveEvidence } from "./lib";
import { decryptRelaySecret } from "../../src/client/relay/relay-vault";
import { createPorts } from "../../src/client/stellar/ports";
import { sweepToWallet } from "../../src/client/relay/rescue-sweep";
import { MemoryStore, OperationStore } from "../../src/client/storage/operation-store";
import { diagnoseRelay } from "../../src/domain/recovery/recovery-policy";

const e = env();
const vaultPath = arg("vault"); const assetArg = arg("asset");
if (!vaultPath || !assetArg) { console.error("Usage: --vault <file> --asset CODE:ISSUER [--wallet C... --sweep]"); process.exit(2); }
const [code, issuer] = assetArg.split(":"); const asset = { code: code!, issuer: issuer! };
const blob = JSON.parse(readFileSync(vaultPath, "utf8"));
let pass = process.env.RECOVERY_CODE;
if (!pass) { const rl = createInterface({ input: process.stdin, output: process.stdout }); pass = await rl.question("Recovery code: "); rl.close(); }
const kp = Keypair.fromSecret(await decryptRelaySecret(blob, pass.trim()));
console.log("Vault unlocked. Relay:", kp.publicKey());

const ports = createPorts({ rpcUrl: e.STELLAR_SOROBAN_RPC_URL, horizonUrl: e.STELLAR_HORIZON_URL, friendbotUrl: e.FRIENDBOT_URL });
const bal = await ports.classic.balances(kp.publicKey(), asset);
const diagnosis = diagnoseRelay({ relayExists: !!bal, hasTrustline: !!bal?.hasTrustline, relayAssetBalance: bal?.asset ?? "0", state: "RESCUE_REQUIRED", paymentConfirmed: false, vault: "unlocked" });
console.log({ balances: bal, diagnosis });

if (flag("sweep")) {
  const wallet = arg("wallet");
  if (!wallet?.startsWith("C")) { console.error("--wallet C... is required to sweep"); process.exit(2); }
  if (!bal || Number(bal.asset) === 0) { console.log("Nothing to sweep."); process.exit(0); }
  console.log(`\nPREVIEW: transfer ${bal.asset} ${asset.code} from ${kp.publicKey()} to ${wallet}`);
  if (!flag("yes")) { const rl = createInterface({ input: process.stdin, output: process.stdout }); const ok = (await rl.question("Type 'sweep' to confirm: ")).trim() === "sweep"; rl.close(); if (!ok) { console.log("Cancelled."); process.exit(0); } }
  const store = new OperationStore(new MemoryStore());
  await store.saveOperation({ id: "cli", anchorId: "-", wallet, relay: kp.publicKey(), assetCode: asset.code, operationToken: "-", state: "RESCUE_REQUIRED", timeline: [], updatedAt: "" });
  const r = await sweepToWallet({ ports, store, operationId: "cli", relay: kp, walletContract: wallet, asset, amount: bal.asset });
  console.log("sweep outcome:", r.outcome, r.hash, `${e.STELLAR_EXPLORER_BASE_URL}/tx/${r.hash}`);
  saveEvidence("05-recover-relay", { relay: kp.publicKey(), wallet, asset, sweep: r });
}
