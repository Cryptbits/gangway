// FIXTURE BUILDER: synthesises SEP-45 challenges locally. Not anchor output.
import { Address, Keypair, Networks, authorizeInvocation, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { encodeAuthEntries } from "../../src/protocol/auth-entries";

export const WEB_AUTH_CONTRACT = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const CLIENT_C = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";

export function invocation(args: Record<string, string>, contract = WEB_AUTH_CONTRACT, fn = "web_auth_verify", subs: xdr.SorobanAuthorizedInvocation[] = []) {
  const keys = Object.keys(args).sort();
  const map = xdr.ScVal.scvMap(keys.map((k) => new xdr.ScMapEntry({ key: nativeToScVal(k, { type: "symbol" }), val: nativeToScVal(args[k]!, { type: "string" }) })));
  const c = new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args: [map] });
  return new xdr.SorobanAuthorizedInvocation({ function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(c), subInvocations: subs });
}

export function unsignedClientEntry(client: string, inv: xdr.SorobanAuthorizedInvocation) {
  const creds = xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
    address: new Address(client).toScAddress(), nonce: 12345n, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid(),
  }));
  return new xdr.SorobanAuthorizationEntry({ credentials: creds, rootInvocation: inv });
}

export async function makeChallenge(opts: { server: Keypair; overrides?: Record<string, string>; client?: string; expiry?: number; authV2?: boolean; subs?: xdr.SorobanAuthorizedInvocation[]; contract?: string; forgedSignature?: boolean }) {
  const client = opts.client ?? CLIENT_C;
  const args = {
    account: client, home_domain: "anchor.example", web_auth_domain: "anchor.example",
    web_auth_domain_account: opts.server.publicKey(), nonce: "777", ...opts.overrides,
  };
  const inv = invocation(args, opts.contract, "web_auth_verify", opts.subs);
  const forger = Keypair.random();
  const serverEntry = await authorizeInvocation({ signer: opts.forgedSignature ? async (_p: unknown, payload: Uint8Array) => ({
    // The SDK refuses mismatched Ed25519 signatures, so forge via a verbatim ScVal in the standard shape.
    signatureScVal: xdr.ScVal.scvVec([xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("public_key"), val: xdr.ScVal.scvBytes(opts.server.rawPublicKey()) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("signature"), val: xdr.ScVal.scvBytes(forger.sign(Buffer.from(payload))) }),
    ])]),
  }) : opts.server, publicKey: opts.server.publicKey(), validUntilLedgerSeq: opts.expiry ?? 5000, invocation: inv, networkPassphrase: Networks.TESTNET, authV2: opts.authV2 });
  const clientEntry = unsignedClientEntry(client, inv);
  return { b64: encodeAuthEntries([serverEntry, clientEntry]), args };
}
