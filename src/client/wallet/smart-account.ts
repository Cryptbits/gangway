import { Address, rpc, xdr } from "@stellar/stellar-sdk";
import { SmartAccountKit, IndexedDBStorage } from "smart-account-kit";
import { GangwayError } from "../../domain/errors/errors";
import { toKitAmount } from "../../domain/amounts";
import { WalletMetaStore, connectExistingWallet, createAndDeployWallet, restoreWallet, resumeWalletDeployment, type LifecycleDeps } from "./wallet-lifecycle";
import { encodeAuthEntries } from "../../protocol/auth-entries";
import { validateSep45Challenge } from "../../protocol/sep45-challenge";
import { simulateChallengeFootprint } from "../../protocol/sep45-simulation";
import { pickContextRuleIds } from "./context-rules";
export { simulateChallengeFootprint };
import type { PublicConfig } from "../config";
import type { GangwayApi } from "../api/gangway-api";

/**
 * Thin wrapper over the Stellar Smart Account Kit (0.11.x, unaudited: testnet only, tiny balances).
 * Every passkey prompt originates here. Nothing here touches the Gangway server with key material.
 */
export function createKit(cfg: PublicConfig): SmartAccountKit {
  return new SmartAccountKit({
    rpcUrl: cfg.rpcUrl,
    networkPassphrase: cfg.networkPassphrase,
    accountWasmHash: cfg.accountWasmHash,
    webauthnVerifierAddress: cfg.webauthnVerifier,
    // Gangway's own same-origin fee sponsor (src/app/api/relayer). Used for deployment and for passkey transfers.
    relayerUrl: `${cfg.apiBase}/api/relayer`,
    horizonUrl: cfg.horizonUrl,
    // The kit defaults to MemoryStorage, which forgets credentials, pending deployments and the session on every reload.
    // Reload recovery and silent reconnect depend on this being durable.
    storage: new IndexedDBStorage(),
  });
}

/** Real on-chain existence check for a contract instance (works for any contract, wallets included). */
export function contractExistsOn(server: rpc.Server) {
  return async (contractId: string): Promise<boolean> => {
    const key = xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
      contract: new Address(contractId).toScAddress(), key: xdr.ScVal.scvLedgerKeyContractInstance(), durability: xdr.ContractDataDurability.persistent,
    }));
    return (await server.getLedgerEntries(key)).entries.length > 0;
  };
}

/** Everything the wallet lifecycle needs. `kit` satisfies the lifecycle's structural port (enforced by tsc here). */
export function lifecycleDeps(kit: SmartAccountKit, server: rpc.Server): LifecycleDeps {
  return { kit, contractExists: contractExistsOn(server), meta: new WalletMetaStore() };
}

/** Passkey + deployment + on-chain verification + connection. Throws a GangwayError (WALLET_*) unless the wallet is really usable. */
export const createPasskeyWallet = (d: LifecycleDeps, appName: string, userName: string) => createAndDeployWallet(d, { appName, userName });
export const connectPasskeyWallet = (d: LifecycleDeps) => connectExistingWallet(d);
export const resumePasskeyWallet = (d: LifecycleDeps, credentialId: string) => resumeWalletDeployment(d, credentialId);
export const restorePasskeyWallet = (d: LifecycleDeps) => restoreWallet(d);

/**
 * Passkey-authorised SAC transfer: smart wallet -> relay (G address). `amount` is a decimal string in WHOLE token units;
 * the kit scales by the token's on-chain decimals (SAC = 7), so "5" moves 5 SRT. Refuses amounts a JS number cannot hold exactly.
 */
export async function transferToRelay(kit: SmartAccountKit, sacContractId: string, relayAddress: string, amount: string) {
  let units: number;
  try { units = toKitAmount(amount); } catch (e) { throw new GangwayError("BAD_REQUEST", e instanceof Error ? e.message : "Invalid amount"); }
  const r = await kit.transfer(sacContractId, relayAddress, units);
  if (!r.success) throw new GangwayError("TX_VERIFICATION_FAILED", r.error?.message ?? "Smart-wallet transfer failed", { ...(r.hash ? { txHash: r.hash } : {}) });
  return { hash: r.hash };
}

/**
 * SEP-45 login for a passkey wallet:
 * challenge (via Gangway, which already validated it) -> re-validate locally -> simulate footprint ->
 * passkey signs ONLY the client entry -> exchange for a JWT (returned to memory, never persisted).
 */
export async function authenticateSep45(p: { kit: SmartAccountKit; api: GangwayApi; cfg: PublicConfig; rpcServer: rpc.Server }): Promise<string> {
  const account = p.kit.contractId;
  if (!account) throw new GangwayError("UNAUTHENTICATED", "Connect a wallet first");
  const ch = await p.api.challenge(p.cfg.anchorId, { method: "sep45", account });
  const ledger = (await p.rpcServer.getLatestLedger()).sequence;
  const exp = ch.expected;
  const validated = validateSep45Challenge(ch.challenge, {
    clientAccount: account, homeDomain: exp.homeDomain, webAuthDomain: exp.webAuthDomain, webAuthContractId: exp.webAuthContractId!,
    serverSigningKey: exp.serverSigningKey, networkPassphrase: p.cfg.networkPassphrase, checkServerSignature: true, currentLedger: ledger,
  });
  const problems = await simulateChallengeFootprint(p.rpcServer, ch.challenge, { clientAccount: account, serverAccount: exp.serverSigningKey, webAuthContractId: exp.webAuthContractId! });
  if (problems.length) throw new GangwayError("CHALLENGE_INVALID", `Challenge failed simulation checks: ${problems.join("; ")}`);

  const entries = validated.entries;
  const clientEntry = entries[validated.clientEntryIndex]!;
  // The kit refuses to sign without explicit rule ids (they are committed into the signed digest), so resolve them from the wallet's own rules.
  const contextRuleIds = pickContextRuleIds(await p.kit.rules.list(), exp.webAuthContractId!, ledger);
  const signed = await p.kit.signAuthEntry(clientEntry, { expiration: ledger + 100, contextRuleIds });
  entries[validated.clientEntryIndex] = signed;
  const token = await p.api.token(p.cfg.anchorId, { method: "sep45", account, signedChallenge: encodeAuthEntries(entries) });
  return token.token;
}
