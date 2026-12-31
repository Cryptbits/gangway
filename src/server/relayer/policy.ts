/**
 * What the fee payer is willing to pay for. The endpoint is public, so anything not listed here is refused:
 *  1. deploying the pinned smart-account WASM through the kit's shared deployer;
 *  2. `transfer` on an approved Stellar Asset Contract, sent from a smart wallet (C...) and authorised by that wallet.
 * Source-account credentials are always refused: the fee payer's envelope signature would authorise them.
 */
import { Address, Keypair, hash, xdr } from "@stellar/stellar-sdk";
import { GangwayError } from "../../domain/errors/errors";

/** smart-account-kit's public deployer identity. It only signs the deploy authorization; it never pays. */
export const SHARED_DEPLOYER = Keypair.fromRawEd25519Seed(hash(Buffer.from("openzeppelin-smart-account-kit"))).publicKey();

export interface SponsorPolicy { accountWasmHash: string; tokenContracts: ReadonlySet<string> }
export interface SponsoredCall { kind: "deploy" | "transfer"; func: xdr.HostFunction; auth: xdr.SorobanAuthorizationEntry[] }

const refuse = (why: string) => new GangwayError("BAD_REQUEST", `Sponsorship refused: ${why}`);

function signerOf(entry: xdr.SorobanAuthorizationEntry): string {
  const c = entry.credentials;
  if (c.type === "sorobanCredentialsAddress") return Address.fromScAddress(c.address.address).toString();
  if (c.type === "sorobanCredentialsAddressV2") return Address.fromScAddress(c.addressV2.address).toString();
  throw refuse("unsupported authorization credentials");
}

export function checkSponsoredCall(body: unknown, policy: SponsorPolicy): SponsoredCall {
  const b = body as { func?: unknown; auth?: unknown } | undefined;
  if (typeof b?.func !== "string" || !Array.isArray(b.auth) || b.auth.length !== 1 || typeof b.auth[0] !== "string")
    throw refuse("expected `func` and exactly one `auth` entry");
  let func: xdr.HostFunction; let entry: xdr.SorobanAuthorizationEntry;
  try { func = xdr.HostFunction.fromXdr(b.func, "base64"); entry = xdr.SorobanAuthorizationEntry.fromXdr(b.auth[0], "base64"); }
  catch { throw refuse("malformed XDR"); }
  const signer = signerOf(entry);
  const root = entry.rootInvocation;
  if (root.subInvocations.length !== 0) throw refuse("nested invocations are not allowed");

  if (func.type === "hostFunctionTypeCreateContractV2") {
    const create = func.createContractV2;
    const exe = create.executable;
    if (exe.type !== "contractExecutableWasm" || xdr.encodeBytes(exe.wasmHash.toBytes(), "hex") !== policy.accountWasmHash)
      throw refuse("only the pinned smart-account WASM can be deployed");
    const pre = create.contractIdPreimage;
    if (pre.type !== "contractIdPreimageFromAddress" || Address.fromScAddress(pre.fromAddress.address).toString() !== SHARED_DEPLOYER || signer !== SHARED_DEPLOYER)
      throw refuse("deployment must use the smart-account deployer");
    const authorized = root.function;
    if (authorized.type !== "sorobanAuthorizedFunctionTypeCreateContractV2HostFn" || authorized.createContractV2HostFn.toXdr("base64") !== create.toXdr("base64"))
      throw refuse("authorization does not match the deployment");
    return { kind: "deploy", func, auth: [entry] };
  }

  if (func.type === "hostFunctionTypeInvokeContract") {
    const call = func.invokeContract;
    const contract = Address.fromScAddress(call.contractAddress).toString();
    if (!policy.tokenContracts.has(contract)) throw refuse("token contract is not approved");
    if (String(call.functionName) !== "transfer" || call.args.length !== 3) throw refuse("only token transfers are sponsored");
    const from = Address.fromScVal(call.args[0]!).toString();
    if (!from.startsWith("C") || signer !== from) throw refuse("the sending smart wallet must authorise the transfer");
    const authorized = root.function;
    if (authorized.type !== "sorobanAuthorizedFunctionTypeContractFn" || authorized.contractFn.toXdr("base64") !== call.toXdr("base64"))
      throw refuse("authorization does not match the transfer");
    return { kind: "transfer", func, auth: [entry] };
  }
  throw refuse("unsupported operation");
}
