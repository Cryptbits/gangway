const SENSITIVE_KEY = /token|jwt|secret|authorization|password|passphrase|seed|private|recovery|cookie|signature|credential/i;
const JWT = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*\b/g;
const STELLAR_SECRET = /\bS[A-Z2-7]{55}\b/g;
const OP_TOKEN = /\bv1\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/g;

export const REDACTED = "[REDACTED]";

export function redactString(s: string): string {
  return s.replace(JWT, REDACTED).replace(STELLAR_SECRET, REDACTED).replace(OP_TOKEN, REDACTED);
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[TRUNCATED]";
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SENSITIVE_KEY.test(k) ? REDACTED : redact(v, depth + 1)]));
  }
  return value;
}
