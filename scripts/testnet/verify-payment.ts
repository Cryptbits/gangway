/** Independent verification of a relay->anchor payment from public chain data, using the same verifier the API uses. */
import { arg, env, saveEvidence } from "./lib";
import { HorizonReader } from "../../src/server/stellar/network";
import { verifyRelayPayment } from "../../src/server/stellar/transaction-verifier";
import type { MemoType } from "../../src/domain/schemas/withdrawal";

const e = env();
const need = (n: string) => arg(n) ?? (console.error(`Missing --${n}\nUsage: npm run testnet:verify -- --hash H --relay G --dest G --asset CODE:ISSUER --amount N --memo-type text|id|hash --memo VALUE`), process.exit(2));
const [code, issuer] = need("asset").split(":");
const h = new HorizonReader(e.STELLAR_HORIZON_URL);
const { tx, ops } = await h.getTransaction(need("hash"));
const r = verifyRelayPayment(tx, ops, { relayAccount: need("relay"), anchorAccount: need("dest"), asset: { code: code!, issuer: issuer! }, amount: need("amount"), memoType: need("memo-type") as MemoType, memo: need("memo") });
console.log(JSON.stringify({ result: r, ledger: tx.ledger, created_at: tx.created_at }, null, 2));
saveEvidence("04-verify-payment", { hash: tx.hash, result: r });
process.exit(r.ok ? 0 : 1);
