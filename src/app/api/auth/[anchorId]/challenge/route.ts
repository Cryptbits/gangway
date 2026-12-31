import { z } from "zod";
import { handler, optionsHandler } from "../../../../../server/http/handler";
import { parseBody } from "../../../../../server/security/validation";
import { anchorContext, defaultDeps } from "../../../../../server/withdrawals/context";
import { requestChallenge } from "../../../../../server/protocols/auth";

export const dynamic = "force-dynamic";
const Body = z.object({ method: z.enum(["sep10", "sep45"]), account: z.string().min(56).max(69) }).strict();

export const POST = handler("auth.challenge", async ({ params, body }) => {
  const input = parseBody(Body, body);
  const { anchor, http, capabilities } = await anchorContext(defaultDeps(), params.anchorId!);
  return requestChallenge(http, anchor, capabilities, input.method, input.account);
});
export const OPTIONS = optionsHandler;
