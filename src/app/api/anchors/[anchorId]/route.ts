import { handler, optionsHandler } from "../../../../server/http/handler";
import { getAnchor } from "../../../../server/config/anchors";

export const dynamic = "force-dynamic";
export const GET = handler("anchors.get", async ({ params }) => {
  const a = getAnchor(params.anchorId!);
  return { id: a.id, homeDomain: a.homeDomain, assets: a.assets };
});
export const OPTIONS = optionsHandler;
