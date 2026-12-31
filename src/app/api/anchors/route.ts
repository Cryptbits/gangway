import { handler, optionsHandler } from "../../../server/http/handler";
import { loadAnchors } from "../../../server/config/anchors";

export const dynamic = "force-dynamic";
export const GET = handler("anchors.list", async () => ({
  anchors: loadAnchors().map((a) => ({ id: a.id, homeDomain: a.homeDomain, assets: a.assets })),
}));
export const OPTIONS = optionsHandler;
