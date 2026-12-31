/**
 * Obtains testnet anchor-issued asset for a classic helper account via SEP-10 + SEP-24 interactive DEPOSIT.
 * Needs YOUR BROWSER for the anchor's interactive page. Then run 03-fund-wallet to move it into the passkey wallet.
 */
import { Keypair, Asset } from "@stellar/stellar-sdk";
import { anchor, arg, env, funder, saveEvidence, sleep } from "./lib";
import { getCapabilities } from "../../src/server/anchors/capability-cache";
import { AnchorHttp } from "../../src/server/anchors/anchor-client";
import { requestChallenge, exchangeToken } from "../../src/server/protocols/auth";
import { validateInteractiveUrl, InteractiveResponseSchema, fetchTransaction } from "../../src/server/protocols/sep24";
import { createPorts } from "../../src/client/stellar/ports";
import { buildTrustlineTx } from "../../src/client/relay/relay-tx";
import { Transaction } from "@stellar/stellar-sdk";

const e = env(); const a = anchor(); const kp: Keypair = funder();
const { capabilities } = await getCapabilities(a, undefined, true);
const asset = a.assets[0]!;
const ports = createPorts({ rpcUrl: e.STELLAR_SOROBAN_RPC_URL, horizonUrl: e.STELLAR_HORIZON_URL, friendbotUrl: e.FRIENDBOT_URL });

console.log(`Helper account: ${kp.publicKey()}`);
let bal = await ports.classic.balances(kp.publicKey(), asset);
if (!bal) { await ports.classic.friendbot(kp.publicKey()); await sleep(4000); bal = await ports.classic.balances(kp.publicKey(), asset); }
if (!bal) throw new Error("Friendbot funding did not appear");
if (!bal.hasTrustline) {
  const tx = buildTrustlineTx(await ports.classic.loadAccount(kp.publicKey()), new Asset(asset.code, asset.issuer)); tx.sign(kp);
  await ports.classic.submit(tx.toXDR()); await sleep(5000); console.log("Trustline tx:", Buffer.from(tx.hash()).toString("hex"));
}

const http = new AnchorHttp(a);
const ch = await requestChallenge(http, a, capabilities, "sep10", kp.publicKey());
const signed = new Transaction(ch.challenge, e.STELLAR_NETWORK_PASSPHRASE); signed.sign(kp);
const jwt = await exchangeToken(http, a, capabilities, "sep10", kp.publicKey(), signed.toXDR());
console.log("SEP-10 authentication OK (token kept in memory).");

const amount = arg("amount") ?? "10";
const r = await http.postForm(`${capabilities.sep24.transferServer}/transactions/deposit/interactive`, { asset_code: asset.code, asset_issuer: asset.issuer, account: kp.publicKey(), amount, lang: "en" }, jwt);
const parsed = InteractiveResponseSchema.safeParse(r.json);
if (r.status >= 400 || !parsed.success) { console.error("Deposit initiation failed:", r.status, JSON.stringify(r.json)); process.exit(1); }
const url = validateInteractiveUrl(parsed.data.url, a.allowedOrigins);
console.log(`\n>>> OPEN THIS URL IN YOUR BROWSER AND COMPLETE THE ANCHOR'S FORM:\n${url}\n`);

let last = "";
for (let i = 0; i < 120; i++) {
  let tx;
  try { tx = await fetchTransaction(http, capabilities.sep24.transferServer!, jwt, parsed.data.id); }
  catch (err) {
    // A slow anchor must not abort a deposit that is still in progress.
    console.log(new Date().toISOString(), "poll failed, retrying:", (err as Error).message);
    await sleep(5000); continue;
  }
  if (tx.status !== last) { console.log(new Date().toISOString(), "anchor status:", tx.status); last = tx.status; }
  if (tx.status === "completed" || ["error", "expired", "no_market", "too_small", "too_large", "refunded"].includes(tx.status)) {
    const after = await ports.classic.balances(kp.publicKey(), asset);
    console.log(`Helper ${asset.code} balance now: ${after?.asset}`);
    console.log("Evidence:", saveEvidence("02-funder-deposit", { helper: kp.publicKey(), anchorTx: { id: tx.id, status: tx.status, stellar_transaction_id: tx.stellar_transaction_id }, balance: after }));
    process.exit(tx.status === "completed" ? 0 : 1);
  }
  await sleep(5000);
}
console.log("Timed out waiting for the anchor; rerun to poll again (the deposit may still complete).");
