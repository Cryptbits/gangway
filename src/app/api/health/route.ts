import { handler, optionsHandler } from "../../../server/http/handler";
import { loadEnv } from "../../../server/config/environment";

export const dynamic = "force-dynamic";
export const GET = handler("health", async () => {
  const env = loadEnv();
  return { status: "ok", network: env.STELLAR_NETWORK, anchors: env.ANCHOR_ALLOWLIST, build: process.env.GANGWAY_BUILD_ID ?? "dev" };
});
export const OPTIONS = optionsHandler;
