import { handler, optionsHandler } from "../../../../server/http/handler";
import { GangwayError } from "../../../../domain/errors/errors";
import { bearer } from "../../../../server/security/validation";
import { defaultDeps } from "../../../../server/withdrawals/context";
import { refreshWithdrawal } from "../../../../server/withdrawals/withdrawal-service";

export const dynamic = "force-dynamic";
export const GET = handler("withdrawals.get", async ({ req, params }) => {
  const token = req.headers.get("x-gangway-operation");
  if (!token) throw new GangwayError("INVALID_OPERATION_TOKEN", "Missing X-Gangway-Operation header");
  return refreshWithdrawal(defaultDeps(), params.operationId!, token, bearer(req.headers.get("authorization")));
}, { operationParam: "operationId" });
export const OPTIONS = optionsHandler;
