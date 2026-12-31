import { createHash } from "node:crypto";
import { handler, idempotency, optionsHandler } from "../../../server/http/handler";
import { bearer, parseBody } from "../../../server/security/validation";
import { defaultDeps } from "../../../server/withdrawals/context";
import { CreateWithdrawalSchema, createWithdrawal } from "../../../server/withdrawals/withdrawal-service";

export const dynamic = "force-dynamic";
export const POST = handler("withdrawals.create", async ({ req, body }) => {
  const jwt = bearer(req.headers.get("authorization"));
  const input = parseBody(CreateWithdrawalSchema, body);
  const key = req.headers.get("idempotency-key") ?? "";
  // Fingerprint includes a hash of the JWT so a different session cannot replay another's cached result.
  const fp = { input, jwt: createHash("sha256").update(jwt).digest("hex") };
  return idempotency.run("withdrawals.create", key, fp, () => createWithdrawal(defaultDeps(), input, jwt));
});
export const OPTIONS = optionsHandler;
