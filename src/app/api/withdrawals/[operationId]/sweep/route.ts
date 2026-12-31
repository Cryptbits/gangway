import { handler, idempotency, optionsHandler } from "../../../../../server/http/handler";
import { GangwayError } from "../../../../../domain/errors/errors";
import { parseBody } from "../../../../../server/security/validation";
import { defaultDeps } from "../../../../../server/withdrawals/context";
import { PaymentEvidenceSchema, verifySweepEvidence } from "../../../../../server/withdrawals/withdrawal-service";

export const dynamic = "force-dynamic";
export const POST = handler("withdrawals.sweep", async ({ req, params, body }) => {
  const token = req.headers.get("x-gangway-operation");
  if (!token) throw new GangwayError("INVALID_OPERATION_TOKEN", "Missing X-Gangway-Operation header");
  const { txHash } = parseBody(PaymentEvidenceSchema, body);
  const key = req.headers.get("idempotency-key") ?? "";
  return idempotency.run(`sweep:${params.operationId}`, key, { txHash }, () => verifySweepEvidence(defaultDeps(), params.operationId!, token, txHash));
}, { operationParam: "operationId" });
export const OPTIONS = optionsHandler;
