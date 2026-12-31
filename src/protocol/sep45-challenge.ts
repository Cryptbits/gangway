import { Buffer } from "buffer";
import { Address, Keypair, StrKey, hash, inspectAuthEntry, buildAuthorizationEntryPreimage, scValToNative, xdr } from "@stellar/stellar-sdk";
import { decodeAuthEntries } from "./auth-entries";

export interface Sep45Expectations {
  clientAccount: string;       // C... address being authenticated
  homeDomain: string;
  webAuthDomain: string;       // server domain (host[:port]) of WEB_AUTH_FOR_CONTRACTS_ENDPOINT
  webAuthContractId: string;   // WEB_AUTH_CONTRACT_ID from stellar.toml
  serverSigningKey: string;    // SIGNING_KEY from stellar.toml
  networkPassphrase: string;
  /** Client verifies the server's signature before signing. A relaying backend may skip nothing but must not sign. */
  checkServerSignature: boolean;
  /** For the token step: client entry must be present and signed. */
  requireClientSignature?: boolean;
  currentLedger?: number;
}

export class Sep45ChallengeError extends Error {
  readonly code = "CHALLENGE_INVALID";
}
const bad = (m: string): never => { throw new Sep45ChallengeError(m); };

export interface ValidatedChallenge {
  entries: xdr.SorobanAuthorizationEntry[];
  clientEntryIndex: number;
  nonce: string;
  args: Record<string, string>;
}

const REQUIRED_ARGS = ["account", "home_domain", "web_auth_domain", "web_auth_domain_account", "nonce"] as const;

/**
 * Validates a SEP-45 challenge per the spec's client checklist: no sub-invocations, exact contract & function,
 * identical expected args across entries, a valid server-signed entry and exactly one client entry.
 */
export function validateSep45Challenge(b64: string, exp: Sep45Expectations): ValidatedChallenge {
  let entries: xdr.SorobanAuthorizationEntry[];
  try { entries = decodeAuthEntries(b64); } catch { return bad("Challenge is not valid SorobanAuthorizationEntry XDR"); }
  if (entries.length < 2) bad("Challenge must contain a client entry and a server entry");
  if (!StrKey.isValidContract(exp.clientAccount)) bad("Client account must be a C address");

  let sharedArgs: Record<string, string> | undefined;
  let clientIdx = -1;
  let serverOk = false;

  entries.forEach((entry, idx) => {
    if (entry.rootInvocation.subInvocations.length !== 0) bad("Entry contains sub-invocations");
    const fn = entry.rootInvocation.function;
    if (fn.type !== "sorobanAuthorizedFunctionTypeContractFn") bad("Entry is not a contract function invocation");
    const c = (fn as { contractFn: xdr.InvokeContractArgs }).contractFn;
    if (Address.fromScAddress(c.contractAddress).toString() !== exp.webAuthContractId) bad("Entry targets an unexpected contract");
    if (String(c.functionName) !== "web_auth_verify") bad("Entry calls an unexpected function");
    if (c.args.length !== 1) bad("Entry must have exactly one argument map");
    const native = scValToNative(c.args[0]!) as Record<string, unknown>;
    if (typeof native !== "object" || native === null) bad("Entry argument is not a map");
    const args: Record<string, string> = {};
    for (const [k, v] of Object.entries(native)) {
      if (typeof v !== "string") bad(`Argument ${k} is not a string`);
      args[k] = v as string;
    }
    for (const k of REQUIRED_ARGS) if (!args[k]) bad(`Missing argument ${k}`);
    if (args.account !== exp.clientAccount) bad("Challenge account does not match the client account");
    if (args.home_domain !== exp.homeDomain) bad("Challenge home_domain mismatch");
    if (args.web_auth_domain !== exp.webAuthDomain) bad("Challenge web_auth_domain mismatch");
    if (args.web_auth_domain_account !== exp.serverSigningKey) bad("Challenge web_auth_domain_account mismatch");
    if (args.client_domain !== undefined || args.client_domain_account !== undefined) bad("Unexpected client_domain in challenge");
    if (sharedArgs && JSON.stringify(sharedArgs) !== JSON.stringify(Object.fromEntries(Object.entries(args).sort()))) {
      bad("Arguments differ across entries");
    }
    sharedArgs ??= Object.fromEntries(Object.entries(args).sort());

    const info = inspectAuthEntry(entry);
    if (info.address === exp.clientAccount) {
      if (clientIdx !== -1) bad("More than one client entry");
      clientIdx = idx;
      if (exp.requireClientSignature && !info.signed) bad("Client entry is not signed");
    } else if (info.address === exp.serverSigningKey) {
      const node = info.signers[0];
      if (!info.signed || !node || !node.signatures || node.signatures.length !== 1) bad("Server entry is not signed");
      if (exp.checkServerSignature) {
        const sig = node!.signatures![0]!;
        if (sig.publicKey !== exp.serverSigningKey) bad("Server entry signed by unexpected key");
        const expiry = info.signatureExpirationLedger ?? 0;
        if (exp.currentLedger !== undefined && expiry <= exp.currentLedger) bad("Challenge has expired");
        const payload = hash(buildAuthorizationEntryPreimage(entry, expiry, exp.networkPassphrase).toXdr());
        if (!Keypair.fromPublicKey(exp.serverSigningKey).verify(payload, Buffer.from(sig.signature))) bad("Server signature is invalid");
      }
      serverOk = true;
    } else {
      bad("Unexpected authorization entry address");
    }
  });

  if (clientIdx === -1) bad("No client entry found");
  if (!serverOk) bad("No server entry found");
  return { entries, clientEntryIndex: clientIdx, nonce: sharedArgs!.nonce!, args: sharedArgs! };
}
