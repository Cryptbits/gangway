import { StrKey } from "@stellar/stellar-sdk";
import { GangwayError } from "../../domain/errors/errors";
import { loadEnv } from "./environment";

export interface AssetRef { code: string; issuer: string }
export interface AnchorConfig {
  id: string;
  homeDomain: string;
  /** Every origin the backend may contact for this anchor. */
  allowedOrigins: string[];
  /** Assets Gangway is configured to withdraw. Cross-checked against the live toml. */
  assets: AssetRef[];
}

const envKey = (id: string, field: string) => `ANCHOR_${id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_${field}`;

export function parseAsset(s: string): AssetRef {
  const [code, issuer, ...rest] = s.split(":");
  if (rest.length || !code || !issuer || !/^[A-Za-z0-9]{1,12}$/.test(code) || !StrKey.isValidEd25519PublicKey(issuer))
    throw new GangwayError("CONFIG_ERROR", `Invalid asset (expected CODE:ISSUER): ${s}`);
  return { code, issuer };
}

export function loadAnchors(source: NodeJS.ProcessEnv = process.env): AnchorConfig[] {
  const env = loadEnv(source);
  return env.ANCHOR_ALLOWLIST.map((id) => {
    const domain = source[envKey(id, "DOMAIN")];
    if (!domain || !/^[a-z0-9.-]+(:\d+)?$/i.test(domain))
      throw new GangwayError("CONFIG_ERROR", `Missing/invalid ${envKey(id, "DOMAIN")}`);
    const extra = (source[envKey(id, "EXTRA_ORIGINS")] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const origins = [`https://${domain}`, ...extra].map((o) => {
      const u = new URL(o);
      if (u.protocol !== "https:") throw new GangwayError("CONFIG_ERROR", `Anchor origin must be https: ${o}`);
      return u.origin;
    });
    const assets = (source[envKey(id, "ASSETS")] ?? "").split(",").map((s) => s.trim()).filter(Boolean).map(parseAsset);
    if (assets.length === 0) throw new GangwayError("CONFIG_ERROR", `${envKey(id, "ASSETS")} must list CODE:ISSUER`);
    return { id, homeDomain: domain, allowedOrigins: [...new Set(origins)], assets };
  });
}

export function getAnchor(anchorId: string, source: NodeJS.ProcessEnv = process.env): AnchorConfig {
  const a = loadAnchors(source).find((x) => x.id === anchorId);
  if (!a) throw new GangwayError("UNKNOWN_ANCHOR", "Unknown anchor");
  return a;
}
