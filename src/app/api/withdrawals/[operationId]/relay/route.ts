import { handler, optionsHandler } from "../../../../../server/http/handler";
import { GangwayError } from "../../../../../domain/errors/errors";
import { parseBody } from "../../../../../server/security/validation";
import { defaultDeps } from "../../../../../server/withdrawals/context";
import { RelayPhaseSchema, verifyRelay } from "../../../../../server/withdrawals/withdrawal-service";

export const dynamic = "force-dynamic";
export const POST = handler("withdrawals.relay", async ({ req, params, body }) => {
  const token = req.headers.get("x-gangway-operation");
  if (!token) throw new GangwayError("INVALID_OPERATION_TOKEN", "Missing X-Gangway-Operation header");
  return verifyRelay(defaultDeps(), params.operationId!, token, parseBody(RelayPhaseSchema, body));
}, { operationParam: "operationId" });
export const OPTIONS = optionsHandler;
