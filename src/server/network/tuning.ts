import dns from "node:dns";
import net from "node:net";

/**
 * Makes Node's outbound connections behave like curl on slow or IPv6-flaky networks.
 *
 * Node 20+ tries IPv6 and IPv4 in parallel but gives each attempt only 250 ms. On a higher-latency link (or one where
 * IPv6 is advertised but broken) every attempt "times out" and fetch() reports an opaque `fetch failed`, while curl,
 * which waits longer, succeeds. We prefer IPv4 first and allow 3 s per attempt. TLS verification is never touched.
 * Idempotent. Set GANGWAY_NO_NET_TUNING=1 to opt out.
 */
export const ATTEMPT_TIMEOUT_MS = 3000;
let applied = false;

export function tuneNetwork(env: NodeJS.ProcessEnv = process.env): { applied: boolean } {
  if (applied || env.GANGWAY_NO_NET_TUNING === "1") return { applied: false };
  try { dns.setDefaultResultOrder("ipv4first"); } catch { /* older Node: ignore */ }
  try { net.setDefaultAutoSelectFamilyAttemptTimeout(ATTEMPT_TIMEOUT_MS); } catch { /* older Node: ignore */ }
  applied = true;
  return { applied: true };
}
