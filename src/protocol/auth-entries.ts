import { Buffer } from "buffer";
import { xdr } from "@stellar/stellar-sdk";
import { array } from "@stellar/js-xdr";

/** SEP-45 `authorization_entries` is the XDR `SorobanAuthorizationEntry<>` (a variable-length array), base64-encoded. */
const EntryVec = array(xdr.SorobanAuthorizationEntry.schema, 16);

export function decodeAuthEntries(b64: string): xdr.SorobanAuthorizationEntry[] {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length > 64 * 1024) throw new Error("authorization_entries is not valid base64");
  const values = EntryVec.decode(Uint8Array.from(Buffer.from(b64, "base64")));
  return values.map((v) => xdr.SorobanAuthorizationEntry.fromXdrObject(v));
}

export function encodeAuthEntries(entries: xdr.SorobanAuthorizationEntry[]): string {
  return Buffer.from(EntryVec.encode(entries.map((e) => e.toXdrObject()))).toString("base64");
}
