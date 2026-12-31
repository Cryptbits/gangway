import { Account, Address, BASE_FEE, Keypair, Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { decodeAuthEntries } from "./auth-entries";

export interface FootprintExpectations {
  clientAccount: string;
  serverAccount: string;           // SIGNING_KEY (G...)
  webAuthContractId: string;
}

/**
 * SEP-45 client rule: after simulating the signed challenge, the read-write footprint may contain only
 * `contract_data` nonce keys for the client and server accounts, plus (optionally) the web-auth contract's own
 * instance entry if it was archived. Anything else means the challenge has unintended side effects: do not submit.
 * Returns a list of violations (empty = acceptable).
 */
export function checkChallengeFootprint(readWrite: xdr.LedgerKey[], exp: FootprintExpectations): string[] {
  const problems: string[] = [];
  const noncesSeen = new Set<string>();
  for (const k of readWrite) {
    if (k.type !== "contractData") { problems.push(`unexpected ledger key type ${k.type}`); continue; }
    const cd = k.contractData;
    const who = Address.fromScAddress(cd.contract).toString();
    if (cd.key.type === "scvLedgerKeyNonce") {
      if (who !== exp.clientAccount && who !== exp.serverAccount) problems.push(`nonce key for unexpected account ${who}`);
      else noncesSeen.add(who);
    } else if (cd.key.type === "scvLedgerKeyContractInstance") {
      if (who !== exp.webAuthContractId) problems.push(`instance key for unexpected contract ${who}`);
    } else {
      problems.push(`unexpected contract data key ${cd.key.type} on ${who}`);
    }
  }
  return problems;
}

/**
 * Asks the RPC what the challenge would touch, BEFORE the passkey signs anything.
 *
 * Uses `record` auth mode on purpose: at this point the client's entry is still unsigned, and in the default `enforce`
 * mode the smart account's `__check_auth` would run against an empty signature and fail, which would reject every
 * legitimate challenge. `record` reports the footprint (and the nonces that signing will consume) without verifying signatures.
 * Any simulation failure still fails closed.
 */
export async function simulateChallengeFootprint(server: rpc.Server, entriesB64: string, p: FootprintExpectations): Promise<string[]> {
  const entries = decodeAuthEntries(entriesB64);
  const first = entries[0]!.rootInvocation.function;
  if (first.type !== "sorobanAuthorizedFunctionTypeContractFn") return ["not a contract invocation"];
  const args = (first as { contractFn: xdr.InvokeContractArgs }).contractFn.args;
  const source = new Account(Keypair.random().publicKey(), "0"); // simulation does not need a funded source
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: (await server.getNetwork()).passphrase })
    .addOperation(Operation.invokeContractFunction({ contract: p.webAuthContractId, function: "web_auth_verify", args }))
    .setTimeout(30).build();
  const sim = await server.simulateTransaction(tx, undefined, "record");
  if (rpc.Api.isSimulationError(sim)) return [`simulation failed: ${sim.error}`];
  const rw = sim.transactionData.build().resources.footprint.readWrite as xdr.LedgerKey[];
  return checkChallengeFootprint(rw, p);
}
