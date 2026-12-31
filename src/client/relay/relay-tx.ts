import { Buffer } from "buffer";
import {
  Account, Address, Asset, BASE_FEE, Memo, Operation, TransactionBuilder, nativeToScVal, type Transaction,
} from "@stellar/stellar-sdk";
import type { MemoType } from "../../domain/schemas/withdrawal";
import { TESTNET_PASSPHRASE } from "../../shared/constants";
import { toStroops } from "../../server/stellar/transaction-verifier";

export function buildMemo(type: MemoType, value: string): Memo {
  if (type === "text") return Memo.text(value);
  if (type === "id") return Memo.id(value);
  return Memo.hash(Buffer.from(value, "base64").toString("hex"));
}

/** Relay opens a trustline to the withdrawal asset. Signed by the relay only. */
export function buildTrustlineTx(relay: Account, asset: Asset): Transaction {
  return new TransactionBuilder(relay, { fee: BASE_FEE, networkPassphrase: TESTNET_PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset }))
    .setTimeout(120)
    .build();
}

/** Exactly one payment, relay -> anchor, with the anchor-provided memo. */
export function buildAnchorPaymentTx(p: {
  relay: Account; anchor: string; asset: Asset; amount: string; memoType: MemoType; memo: string;
}): Transaction {
  return new TransactionBuilder(p.relay, { fee: BASE_FEE, networkPassphrase: TESTNET_PASSPHRASE })
    .addOperation(Operation.payment({ destination: p.anchor, asset: p.asset, amount: p.amount }))
    .addMemo(buildMemo(p.memoType, p.memo))
    .setTimeout(120)
    .build();
}

/**
 * Sweep = SAC transfer(relay -> smart wallet C-address). A classic Payment cannot
 * target a C-address, so this is a Soroban invocation signed by the relay key.
 * Caller must simulate/assemble (rpc.Server.prepareTransaction) before signing.
 * Amount is in asset units (7 dp) and is converted to i128 stroops.
 */
export function buildSweepTx(p: {
  relay: Account; asset: Asset; walletContract: string; amount: string;
}): Transaction {
  const sac = p.asset.contractId(TESTNET_PASSPHRASE);
  return new TransactionBuilder(p.relay, { fee: BASE_FEE, networkPassphrase: TESTNET_PASSPHRASE })
    .addOperation(
      Operation.invokeContractFunction({
        contract: sac,
        function: "transfer",
        args: [
          new Address(p.relay.accountId()).toScVal(),
          new Address(p.walletContract).toScVal(),
          nativeToScVal(toStroops(p.amount), { type: "i128" }),
        ],
      }),
    )
    .setTimeout(120)
    .build();
}
