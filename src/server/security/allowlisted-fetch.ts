export class DisallowedOriginError extends Error {
  readonly code = "ORIGIN_NOT_ALLOWED";
  constructor(message: string, readonly origin?: string) { super(message); }
}
export class ResponseTooLargeError extends Error {
  readonly code = "RESPONSE_TOO_LARGE";
}

/** Why a request failed before an HTTP response existed. Every value is safe to show to a user or log. */
export type NetworkFailureKind = "dns" | "tls" | "timeout" | "connection" | "redirect" | "aborted" | "unknown";

/**
 * A transport-level failure with the ORIGINAL cause preserved (`cause`) and a safe, classified summary.
 * Never contains request headers, bodies, query strings or credentials.
 */
export class AnchorFetchError extends Error {
  readonly code = "FETCH_FAILED";
  constructor(
    readonly kind: NetworkFailureKind,
    message: string,
    readonly info: { host: string; path: string; causeCode?: string; causeMessage?: string; elapsedMs: number; redirectTo?: string },
    options?: { cause?: unknown },
  ) { super(message, options); }
}

export interface AllowlistedFetchOptions {
  /** Required. Exact origins (scheme+host+port) the caller is permitted to contact. */
  allowedOrigins: readonly string[];
  timeoutMs?: number;
  maxBytes?: number;
  /** Max redirect hops followed for GET requests (each hop re-checked against the allowlist). Default 3. */
  maxRedirects?: number;
  init?: RequestInit;
  fetchImpl?: typeof fetch;
  /** Pause before the single retry of an idempotent GET after a transient transport failure. Default 400 ms. */
  retryDelayMs?: number;
}

export interface AllowlistedResponse { status: number; text: string; finalUrl: string; redirects: number }

const TLS_CODE = /CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|DEPTH_ZERO|HOSTNAME_MISMATCH|ERR_OSSL/i;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function schemeOk(u: URL): boolean { return u.protocol === "https:" || (u.protocol === "http:" && u.hostname === "localhost"); }
function assertAllowed(u: URL, allowed: readonly string[]): void {
  if (!schemeOk(u) || !allowed.includes(u.origin)) throw new DisallowedOriginError(`Origin not allowlisted: ${u.origin}`, u.origin);
}
const printable = (s: string | undefined, n = 200) => s?.replace(/[^\x20-\x7E]/g, "").slice(0, n) || undefined;

/** Walks undici's `TypeError: fetch failed` -> `cause` (and AggregateError.errors) chain to find the real reason. */
export function classifyNetworkError(e: unknown): { kind: NetworkFailureKind; causeCode?: string; causeMessage?: string } {
  const seen = new Set<unknown>();
  const chain: { code?: string; name?: string; message?: string }[] = [];
  const walk = (x: unknown, depth: number) => {
    if (!x || typeof x !== "object" || seen.has(x) || depth > 6) return;
    seen.add(x);
    const o = x as { code?: unknown; name?: unknown; message?: unknown; cause?: unknown; errors?: unknown };
    chain.push({ code: typeof o.code === "string" ? o.code : undefined, name: typeof o.name === "string" ? o.name : undefined, message: typeof o.message === "string" ? o.message : undefined });
    walk(o.cause, depth + 1);
    if (Array.isArray(o.errors)) for (const sub of o.errors) walk(sub, depth + 1);
  };
  walk(e, 0);

  // Prefer the deepest entry that carries an errno/OpenSSL style code; it is the actual cause.
  const withCode = [...chain].reverse().find((c) => c.code);
  const codes = chain.map((c) => c.code ?? "");
  const text = chain.map((c) => c.message ?? "").join(" | ");
  const causeCode = withCode?.code;
  const causeMessage = printable([...chain].reverse().find((c) => c.message && c.message !== "fetch failed")?.message);

  let kind: NetworkFailureKind = "unknown";
  if (chain.some((c) => c.name === "TimeoutError") || codes.some((c) => /^(ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/.test(c))) kind = "timeout";
  else if (chain.some((c) => c.name === "AbortError")) kind = "aborted";
  else if (codes.some((c) => /^(ENOTFOUND|EAI_AGAIN|EAI_FAIL|EAI_NODATA|EAI_NONAME)$/.test(c))) kind = "dns";
  else if (codes.some((c) => TLS_CODE.test(c)) || /certificate|self.signed|ssl|tls/i.test(text)) kind = "tls";
  else if (codes.some((c) => /^(ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EPIPE|ECONNABORTED|UND_ERR_SOCKET)$/.test(c))) kind = "connection";
  else if (/redirect/i.test(text)) kind = "redirect";
  return { kind, causeCode, causeMessage };
}

const TRANSIENT: ReadonlySet<NetworkFailureKind> = new Set(["timeout", "connection", "dns"]);

/**
 * One attempt, plus ONE retry for idempotent GETs when the failure is transient (timeout, reset, refused, DNS blip).
 * Each attempt gets its own timeout. Never retries TLS or redirect problems, and never retries a non-GET request:
 * a replayed POST could double-submit.
 */
async function fetchWithRetry(f: typeof fetch, u: URL, init: RequestInit, timeoutMs: number, idempotent: boolean, delayMs: number): Promise<Response> {
  try { return await f(u, { ...init, signal: AbortSignal.timeout(timeoutMs) }); }
  catch (e) {
    if (!idempotent || !TRANSIENT.has(classifyNetworkError(e).kind)) throw e;
    await new Promise<void>((r) => setTimeout(r, delayMs));
    return f(u, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  }
}

/**
 * Fetch that only talks to https origins on an explicit allowlist (localhost http allowed for dev fixtures only when
 * listed). Redirects are NOT delegated to the platform: for GET requests we follow at most `maxRedirects` hops and
 * re-validate every hop against the allowlist (so a redirect can never leave it); credentials are dropped on a
 * cross-origin hop; non-GET requests are never redirected (a replayed body/Authorization could leak).
 */
export async function allowlistedFetch(url: string, opts: AllowlistedFetchOptions): Promise<AllowlistedResponse> {
  let u = new URL(url);
  assertAllowed(u, opts.allowedOrigins);
  const f = opts.fetchImpl ?? fetch;
  const method = (opts.init?.method ?? "GET").toUpperCase();
  const maxHops = opts.maxRedirects ?? 3;
  const started = Date.now();
  let headers = new Headers(opts.init?.headers);
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const max = opts.maxBytes ?? 1_000_000;

  for (let hop = 0; ; hop++) {
    const info = { host: u.host, path: u.pathname, elapsedMs: 0 };
    let res: Response;
    try {
      res = await fetchWithRetry(f, u, { ...opts.init, headers, redirect: "manual" }, timeoutMs, method === "GET", opts.retryDelayMs ?? 400);
    } catch (e) {
      const c = classifyNetworkError(e);
      throw new AnchorFetchError(c.kind, `Request to ${u.host}${u.pathname} failed (${c.kind}${c.causeCode ? `: ${c.causeCode}` : ""})`,
        { ...info, causeCode: c.causeCode, causeMessage: c.causeMessage, elapsedMs: Date.now() - started }, { cause: e });
    }

    if (REDIRECT_STATUSES.has(res.status)) {
      const loc = res.headers.get("location");
      let next: URL | undefined;
      try { next = loc ? new URL(loc, u) : undefined; } catch { next = undefined; }
      const refuse = (why: string): never => {
        throw new AnchorFetchError("redirect", `Request to ${u.host}${u.pathname} was redirected (HTTP ${res.status}) and the redirect was refused: ${why}`,
          { ...info, causeCode: `HTTP_${res.status}`, causeMessage: why, redirectTo: next ? `${next.origin}${next.pathname}` : undefined, elapsedMs: Date.now() - started });
      };
      if (method !== "GET") return refuse("only GET requests may follow redirects");
      if (!next) return refuse("missing or invalid Location header");
      if (hop >= maxHops) return refuse("too many redirects");
      if (!schemeOk(next) || !opts.allowedOrigins.includes(next.origin)) return refuse(`target origin ${next.origin} is not allowlisted`);
      if (next.origin !== u.origin) { headers = new Headers(headers); headers.delete("authorization"); headers.delete("cookie"); }
      await res.body?.cancel().catch(() => undefined);
      u = next;
      continue;
    }

    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > max) throw new ResponseTooLargeError("Response exceeds limit");
    let buf: Uint8Array;
    try { buf = new Uint8Array(await res.arrayBuffer()); }
    catch (e) {
      const c = classifyNetworkError(e);
      throw new AnchorFetchError(c.kind, `Reading the response from ${u.host}${u.pathname} failed (${c.kind})`, { ...info, causeCode: c.causeCode, causeMessage: c.causeMessage, elapsedMs: Date.now() - started }, { cause: e });
    }
    if (buf.byteLength > max) throw new ResponseTooLargeError("Response exceeds limit");
    return { status: res.status, text: new TextDecoder().decode(buf), finalUrl: u.toString(), redirects: hop };
  }
}
