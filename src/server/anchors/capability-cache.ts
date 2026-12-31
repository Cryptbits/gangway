import type { AnchorConfig } from "../config/anchors";
import { discoverCapabilities, type AnchorCapabilities } from "./capability-discovery";
import type { StellarToml } from "./stellar-toml";

interface Entry { at: number; value: { capabilities: AnchorCapabilities; toml: StellarToml } }
const cache = new Map<string, Entry>();
const TTL_MS = 60_000;

export async function getCapabilities(anchor: AnchorConfig, fetchImpl?: typeof fetch, force = false) {
  const hit = cache.get(anchor.id);
  if (!force && !fetchImpl && hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = await discoverCapabilities(anchor, fetchImpl);
  // Never pin a transient failure: only cache once SEP-24 was actually confirmed.
  if (!fetchImpl && value.capabilities.sep24.supported === "yes") cache.set(anchor.id, { at: Date.now(), value });
  return value;
}
export function clearCapabilityCache(): void { cache.clear(); }
