import { randomUUID } from "node:crypto";
import { GangwayError } from "../../domain/errors/errors";
import { loadEnv } from "../config/environment";
import { logger } from "../observability/logger";
import { IdempotencyStore } from "../security/idempotency";
import { RateLimiter } from "../security/rate-limit";

let ipLimiter: RateLimiter | undefined;
let opLimiter: RateLimiter | undefined;
export const idempotency = new IdempotencyStore();

export interface HandlerCtx {
  req: Request;
  params: Record<string, string>;
  requestId: string;
  /** Parsed JSON body (only for methods with a body). */
  body: unknown;
}
type Fn = (c: HandlerCtx) => Promise<unknown>;

function corsHeaders(req: Request, appOrigin: string): Record<string, string> {
  const origin = req.headers.get("origin");
  const h: Record<string, string> = { "cache-control": "no-store", "x-content-type-options": "nosniff", vary: "Origin" };
  if (origin && origin === appOrigin) {
    h["access-control-allow-origin"] = origin;
    h["access-control-allow-headers"] = "content-type, authorization, idempotency-key, x-gangway-operation";
    h["access-control-allow-methods"] = "GET, POST, OPTIONS";
  }
  return h;
}

async function readBody(req: Request, max: number): Promise<unknown> {
  if (req.method === "GET" || req.method === "HEAD") return undefined;
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > max) throw new GangwayError("PAYLOAD_TOO_LARGE", "Request body too large");
  const text = await req.text();
  if (text.length > max) throw new GangwayError("PAYLOAD_TOO_LARGE", "Request body too large");
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new GangwayError("BAD_REQUEST", "Body must be JSON"); }
}

export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()) || req.headers.get("x-real-ip") || "local";
}

export function handler(name: string, fn: Fn, opts: { operationParam?: string } = {}) {
  return async (req: Request, routeCtx?: { params?: Promise<Record<string, string>> | Record<string, string> }): Promise<Response> => {
    const requestId = randomUUID();
    const started = Date.now();
    let headers: Record<string, string> = { "cache-control": "no-store" };
    try {
      const env = loadEnv();
      const appOrigin = new URL(env.APP_URL).origin;
      headers = corsHeaders(req, appOrigin);
      const origin = req.headers.get("origin");
      if (origin && origin !== appOrigin) throw new GangwayError("FORBIDDEN_ORIGIN", "Origin not allowed");
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });

      ipLimiter ??= new RateLimiter(env.RATE_LIMIT_PER_MINUTE);
      opLimiter ??= new RateLimiter(Math.max(10, Math.floor(env.RATE_LIMIT_PER_MINUTE / 2)));
      if (!ipLimiter.allow(clientIp(req))) throw new GangwayError("RATE_LIMITED", "Too many requests; slow down");

      const params = (await routeCtx?.params) ?? {};
      const opId = opts.operationParam ? params[opts.operationParam] : undefined;
      if (opId && !opLimiter.allow(`op:${opId}`)) throw new GangwayError("RATE_LIMITED", "Too many requests for this operation");

      const body = await readBody(req, env.MAX_BODY_BYTES);
      const data = await fn({ req, params, requestId, body });
      logger.info("api.ok", { name, requestId, ms: Date.now() - started });
      return Response.json(data, { status: 200, headers });
    } catch (e) {
      const err = e instanceof GangwayError ? e : undefined;
      if (!err) logger.error("api.unhandled", { name, requestId, error: e instanceof Error ? e.message : String(e) });
      else logger.warn("api.error", { name, requestId, code: err.code, ms: Date.now() - started });
      const body = { error: { code: err?.code ?? "INTERNAL", message: err ? err.message : "Internal error", requestId, ...(err?.details ? { details: err.details } : {}) } };
      return Response.json(body, { status: err?.httpStatus ?? 500, headers });
    }
  };
}
export const optionsHandler = handler("options", async () => ({}));
