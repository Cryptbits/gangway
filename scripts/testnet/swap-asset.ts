/**
 * Gets the anchor's asset without the anchor's deposit UI: buys it with Friendbot XLM on the testnet DEX.
 * Usage: npm run testnet:swap -- [amount]   then: npm run testnet:fund-wallet -- <C-address> <amount>
 * Works only if testnet currently has liquidity for the asset; it says so if not.
 */
import { Asset, BASE_FEE, Horizon, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { anchor, env, funder, saveEvidence, sleep } from "./lib";

const e = env(); const a = anchor(); const kp = funder(); const ref = a.assets[0]!;
const asset = new Asset(ref.code, ref.issuer);
const amount = process.argv.slice(2).find((x) => !x.startsWith("--")) ?? "10";
const horizon = new Horizon.Server(e.STELLAR_HORIZON_URL);

let account;
try { account = await horizon.loadAccount(kp.publicKey()); }
catch {
  const r = await fetch(`${e.FRIENDBOT_URL}?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`Friendbot failed: HTTP ${r.status}`);
  await sleep(5000); account = await horizon.loadAccount(kp.publicKey());
}
const paths = (await horizon.strictReceivePaths([Asset.native()], asset, amount).call()).records;
const best = paths.sort((x, y) => Number(x.source_amount) - Number(y.source_amount))[0];
if (!best) { console.error(`No testnet DEX path from XLM to ${ref.code} for ${amount}. Use testnet:funder instead.`); process.exit(1); }

const builder = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: e.STELLAR_NETWORK_PASSPHRASE });
if (!account.balances.some((b) => "asset_code" in b && b.asset_code === ref.code && b.asset_issuer === ref.issuer))
  builder.addOperation(Operation.changeTrust({ asset }));
const tx = builder.addOperation(Operation.pathPaymentStrictReceive({
  sendAsset: Asset.native(), sendMax: (Number(best.source_amount) * 1.05).toFixed(7), destination: kp.publicKey(), destAsset: asset, destAmount: amount,
  path: best.path.map((p) => (p.asset_type === "native" ? Asset.native() : new Asset(p.asset_code, p.asset_issuer))),
})).setTimeout(60).build();
tx.sign(kp);
const res = await horizon.submitTransaction(tx);
console.log(`Bought ${amount} ${ref.code}: ${e.STELLAR_EXPLORER_BASE_URL}/tx/${res.hash}`);
console.log("Evidence:", saveEvidence("02-swap", { helper: kp.publicKey(), amount, asset: ref, hash: res.hash }));
