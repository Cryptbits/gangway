import { handler, optionsHandler } from "../../../../../server/http/handler";
import { GangwayError } from "../../../../../domain/errors/errors";
import { parseBody } from "../../../../../server/security/validation";
import { defaultDeps } from "../../../../../server/withdrawals/context";
import { EventSchema, applyEvent } from "../../../../../server/withdrawals/withdrawal-service";

export const dynamic = "force-dynamic";
export const POST = handler("withdrawals.events", async ({ req, params, body }) => {
  const token = req.headers.get("x-gangway-operation");
  if (!token) throw new GangwayError("INVALID_OPERATION_TOKEN", "Missing X-Gangway-Operation header");
  return applyEvent(defaultDeps(), params.operationId!, token, parseBody(EventSchema, body).event);
}, { operationParam: "operationId" });
export const OPTIONS = optionsHandler;
