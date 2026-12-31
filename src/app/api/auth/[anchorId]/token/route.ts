import { z } from "zod";
import { handler, optionsHandler } from "../../../../../server/http/handler";
import { parseBody } from "../../../../../server/security/validation";
import { anchorContext, defaultDeps } from "../../../../../server/withdrawals/context";
import { exchangeToken } from "../../../../../server/protocols/auth";

export const dynamic = "force-dynamic";
const Body = z.object({ method: z.enum(["sep10", "sep45"]), account: z.string().min(56).max(69), signedChallenge: z.string().min(10).max(65_536) }).strict();

export const POST = handler("auth.token", async ({ params, body }) => {
  const input = parseBody(Body, body);
  const { anchor, http, capabilities } = await anchorContext(defaultDeps(), params.anchorId!);
  // The JWT goes straight back to the caller: not stored, not logged (the logger also redacts JWT-shaped strings).
  const token = await exchangeToken(http, anchor, capabilities, input.method, input.account, input.signedChallenge);
  return { token };
});
export const OPTIONS = optionsHandler;
