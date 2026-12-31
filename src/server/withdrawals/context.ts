import { getAnchor, type AnchorConfig } from "../config/anchors";
import { loadEnv, type Env } from "../config/environment";
import { HorizonReader } from "../stellar/network";
import { AnchorHttp } from "../anchors/anchor-client";
import { getCapabilities } from "../anchors/capability-cache";

/** Everything a service needs, injectable for tests. */
export interface Deps {
  env: Env;
  horizon: HorizonReader;
  fetchImpl?: typeof fetch;
  now: () => Date;
  source?: NodeJS.ProcessEnv;
}
export function defaultDeps(over: Partial<Deps> = {}): Deps {
  const env = over.env ?? loadEnv(over.source);
  return { env, horizon: over.horizon ?? new HorizonReader(env.STELLAR_HORIZON_URL, over.fetchImpl), fetchImpl: over.fetchImpl, now: over.now ?? (() => new Date()), source: over.source };
}
export async function anchorContext(deps: Deps, anchorId: string) {
  const anchor: AnchorConfig = getAnchor(anchorId, deps.source);
  const http = new AnchorHttp(anchor, deps.fetchImpl);
  const { capabilities, toml } = await getCapabilities(anchor, deps.fetchImpl);
  return { anchor, http, capabilities, toml };
}
