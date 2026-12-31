/**
 * TESTNET ONLY. Puts test assets into the passkey wallet from the browser: a throwaway account is funded by Friendbot,
 * buys the asset on the Testnet DEX and transfers it to the wallet. No anchor deposit and no terminal.
 */
import { Asset, BASE_FEE, Horizon, Keypair, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { buildSweepTx } from "../relay/relay-tx";
import { TESTNET_PASSPHRASE } from "../../shared/constants";
import { ensureSacDeployed, type Ports } from "./ports";

export interface TestFundsInput {
  ports: Ports; horizonUrl: string; wallet: string; asset: { code: string; issuer: string }; amount: string;
  onStep?: (text: string) => void; sleep?: (ms: number) => Promise<void>;
  horizon?: Pick<Horizon.Server, "loadAccount" | "strictReceivePaths" | "submitTransaction">;
}

export async function getTestFunds(p: TestFundsInput): Promise<{ hash: string }> {
  const horizon = p.horizon ?? new Horizon.Server(p.horizonUrl);
  const sleep = p.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const step = p.onStep ?? (() => undefined);
  const kp = Keypair.random();
  const asset = new Asset(p.asset.code, p.asset.issuer);

  step("Creating a temporary test account…");
  await p.ports.classic.friendbot(kp.publicKey());
  let account;
  for (let i = 0; !account; i++) {
    try { account = await horizon.loadAccount(kp.publicKey()); }
    catch (e) { if (i >= 9) throw e; await sleep(2000); }
  }

  step(`Buying test ${asset.code}…`);
  const paths = (await horizon.strictReceivePaths([Asset.native()], asset, p.amount).call()).records;
  const best = [...paths].sort((a, b) => Number(a.source_amount) - Number(b.source_amount))[0];
  if (!best) throw new Error(`The Testnet exchange has no ${asset.code} on offer right now. Choose another asset and try again.`);
  const buy = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: TESTNET_PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset }))
    .addOperation(Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(), sendMax: (Number(best.source_amount) * 1.1).toFixed(7), destination: kp.publicKey(), destAsset: asset, destAmount: p.amount,
      path: best.path.map((x) => (x.asset_type === "native" ? Asset.native() : new Asset(x.asset_code, x.asset_issuer))),
    }))
    .setTimeout(60).build();
  buy.sign(kp);
  await horizon.submitTransaction(buy);

  step("Sending it to your wallet…");
  const sac = await ensureSacDeployed(p.ports, kp, asset);
  if (sac.deployedNow) await sleep(6000);
  const tx = await p.ports.soroban.prepare(buildSweepTx({ relay: await p.ports.soroban.getAccount(kp.publicKey()), asset, walletContract: p.wallet, amount: p.amount }));
  tx.sign(kp);
  const hash = Buffer.from(tx.hash()).toString("hex");
  await p.ports.soroban.submit(tx.toXDR());
  for (let i = 0; i < 30; i++) {
    const outcome = await p.ports.soroban.lookup(hash);
    if (outcome === "SUCCESS") return { hash };
    if (outcome === "FAILED") throw new Error("The transfer to your wallet failed on-chain.");
    await sleep(2000);
  }
  throw new Error("The transfer is still pending. Refresh your balance in a minute.");
}
