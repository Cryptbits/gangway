import { handler, optionsHandler } from "../../../../../server/http/handler";
import { getAnchor } from "../../../../../server/config/anchors";
import { getCapabilities } from "../../../../../server/anchors/capability-cache";

export const dynamic = "force-dynamic";
export const GET = handler("anchors.info", async ({ params, req }) => {
  const a = getAnchor(params.anchorId!);
  const force = new URL(req.url).searchParams.get("refresh") === "1";
  const { capabilities } = await getCapabilities(a, undefined, force);
  return capabilities;
});
export const OPTIONS = optionsHandler;
