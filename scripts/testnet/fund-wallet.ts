/** Moves anchor asset from the helper account into your passkey smart wallet via a SAC transfer. Usage: npm run testnet:fund-wallet -- <C-address> <amount> */
import { Asset } from "@stellar/stellar-sdk";
import { anchor, env, funder, saveEvidence, sleep } from "./lib";
import { createPorts, ensureSacDeployed } from "../../src/client/stellar/ports";
import { buildSweepTx } from "../../src/client/relay/relay-tx";
import { toStroopsStrict } from "../../src/domain/amounts";

const [wallet, amount] = process.argv.slice(2).filter((x) => !x.startsWith("--"));
if (!wallet?.startsWith("C") || !amount) { console.error("Usage: npm run testnet:fund-wallet -- <C... smart wallet> <amount>"); process.exit(2); }
const e = env(); const a = anchor(); const kp = funder(); const asset = a.assets[0]!;
const ports = createPorts({ rpcUrl: e.STELLAR_SOROBAN_RPC_URL, horizonUrl: e.STELLAR_HORIZON_URL, friendbotUrl: e.FRIENDBOT_URL });
const bal = await ports.classic.balances(kp.publicKey(), asset);
if (!bal || toStroopsStrict(bal.asset) < toStroopsStrict(amount)) { console.error(`Helper holds ${bal?.asset ?? "nothing"} ${asset.code}; need ${amount}. Run testnet:funder first.`); process.exit(1); }

const sac = await ensureSacDeployed(ports, kp, new Asset(asset.code, asset.issuer));
console.log("SAC:", sac);
if (sac.deployedNow) await sleep(6000);
const tx = await ports.soroban.prepare(buildSweepTx({ relay: await ports.soroban.getAccount(kp.publicKey()), asset: new Asset(asset.code, asset.issuer), walletContract: wallet, amount }));
tx.sign(kp); await ports.soroban.submit(tx.toXDR());
const hash = Buffer.from(tx.hash()).toString("hex");
for (let i = 0; i < 30; i++) { const o = await ports.soroban.lookup(hash); if (o !== "NOT_FOUND") { console.log("outcome:", o, "hash:", hash); console.log(`${e.STELLAR_EXPLORER_BASE_URL}/tx/${hash}`); saveEvidence("03-fund-wallet", { wallet, amount, hash, outcome: o, sac }); process.exit(o === "SUCCESS" ? 0 : 1); } await sleep(2000); }
console.log("Still pending; check hash on the explorer:", hash);
