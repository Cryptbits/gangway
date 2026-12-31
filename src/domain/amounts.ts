/** Exact 7-decimal fixed-point helpers. Never use floating point for money. */
export function toStroopsStrict(amount: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount);
  if (!m) throw new Error(`invalid amount: ${amount}`);
  return BigInt(m[1]!) * 10_000_000n + BigInt((m[2] ?? "").padEnd(7, "0"));
}
export function fromStroops(s: bigint): string {
  if (s < 0n) throw new Error("negative amount");
  const whole = s / 10_000_000n;
  const frac = (s % 10_000_000n).toString().padStart(7, "0");
  return `${whole}.${frac}`;
}

/**
 * smart-account-kit's `transfer()` takes a JS number of WHOLE token units and scales it by the token's on-chain decimals
 * with exact string arithmetic (verified in kit/tx-ops.js). A float is only safe if its shortest string form is the exact
 * decimal we mean, so we canonicalise and refuse anything that would not round-trip (exponent form, >15-16 digits, etc.).
 */
export function toKitAmount(amount: string): number {
  const stroops = toStroopsStrict(amount); // throws on anything but plain decimals with <= 7 places
  if (stroops <= 0n) throw new Error("amount must be positive");
  const canonical = fromStroops(stroops).replace(/\.?0+$/, "");
  const n = Number(canonical);
  if (!Number.isFinite(n) || String(n) !== canonical) throw new Error(`amount ${amount} cannot be passed to the wallet kit exactly`);
  return n;
}
