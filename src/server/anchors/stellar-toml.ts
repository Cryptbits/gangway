import { parse } from "smol-toml";
import { z } from "zod";
import { GangwayError } from "../../domain/errors/errors";
import type { AnchorHttp } from "./anchor-client";

const Currency = z.object({ code: z.string(), issuer: z.string().optional() }).loose();
export const TomlSchema = z.object({
  NETWORK_PASSPHRASE: z.string().optional(),
  SIGNING_KEY: z.string().optional(),
  TRANSFER_SERVER_SEP0024: z.string().optional(),
  WEB_AUTH_ENDPOINT: z.string().optional(),
  WEB_AUTH_FOR_CONTRACTS_ENDPOINT: z.string().optional(),
  WEB_AUTH_CONTRACT_ID: z.string().optional(),
  CURRENCIES: z.array(Currency).optional(),
  DOCUMENTATION: z.object({ ORG_NAME: z.string().optional() }).loose().optional(),
}).loose();
export type StellarToml = z.infer<typeof TomlSchema>;

export async function fetchStellarToml(http: AnchorHttp, homeDomain: string): Promise<StellarToml> {
  const { status, text } = await http.getText(`https://${homeDomain}/.well-known/stellar.toml`);
  if (status !== 200) throw new GangwayError("ANCHOR_BAD_RESPONSE", `stellar.toml returned HTTP ${status}`, { httpStatus: status, host: homeDomain, path: "/.well-known/stellar.toml" });
  let raw: unknown;
  try { raw = parse(text); } catch { throw new GangwayError("ANCHOR_BAD_RESPONSE", "stellar.toml is not valid TOML"); }
  const r = TomlSchema.safeParse(raw);
  if (!r.success) throw new GangwayError("ANCHOR_BAD_RESPONSE", "stellar.toml has unexpected structure");
  return r.data;
}
