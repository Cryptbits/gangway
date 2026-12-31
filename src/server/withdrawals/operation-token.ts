import { createHmac, timingSafeEqual } from "node:crypto";
import { GangwayError } from "../../domain/errors/errors";
import { OperationSnapshotSchema, type OperationSnapshot } from "../../domain/state-machine/withdrawal-state";

/**
 * Stateless, tamper-evident operation state: `v1.<base64url(json)>.<base64url(hmac)>`.
 * The server holds no database; the client carries the token and the server re-verifies it every time.
 * The HMAC key is a server integrity secret, unrelated to any Stellar key.
 * Replaying an old token only rolls back *claimed* state; every advance is re-verified against anchor/chain data.
 */
const mac = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest();
const b64u = (b: Buffer) => b.toString("base64url");

export function signOperation(op: OperationSnapshot, secret: string): string {
  const body = b64u(Buffer.from(JSON.stringify(OperationSnapshotSchema.parse(op))));
  return `v1.${body}.${b64u(mac(secret, `v1.${body}`))}`;
}

export function verifyOperation(token: string, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): OperationSnapshot {
  const bad = (m: string) => new GangwayError("INVALID_OPERATION_TOKEN", m);
  if (token.length > 16_384) throw bad("Operation token too large");
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw bad("Malformed operation token");
  const expected = mac(secret, `v1.${parts[1]}`);
  const given = Buffer.from(parts[2]!, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw bad("Operation token signature mismatch");
  let parsed;
  try { parsed = OperationSnapshotSchema.safeParse(JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"))); }
  catch { throw bad("Operation token body unreadable"); }
  if (!parsed.success) throw bad("Operation token body invalid");
  if (parsed.data.exp <= nowSeconds) throw bad("Operation token expired");
  return parsed.data;
}
