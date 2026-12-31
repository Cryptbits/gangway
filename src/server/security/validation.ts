import { z } from "zod";
import { GangwayError } from "../../domain/errors/errors";

export function parseBody<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw new GangwayError("BAD_REQUEST", "Request body failed validation", { issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
  return r.data;
}

export function bearer(header: string | null): string {
  const m = /^Bearer ([A-Za-z0-9._-]{20,4096})$/.exec(header ?? "");
  if (!m) throw new GangwayError("UNAUTHENTICATED", "Missing or malformed Authorization: Bearer <anchor token>");
  return m[1]!;
}
