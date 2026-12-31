import { describe, it, expect } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { validateMemo, AmountSchema, Sep24PaymentInstructionsSchema } from "../../src/domain/schemas/withdrawal";
import { verifyRelayPayment, type HorizonTx, type HorizonOp, type ExpectedPayment } from "../../src/server/stellar/transaction-verifier";
import { allowlistedFetch, AnchorFetchError, DisallowedOriginError } from "../../src/server/security/allowlisted-fetch";

// FIXTURES: synthetic data for deterministic unit tests. Not testnet evidence.
const relay = Keypair.random().publicKey();
const anchor = Keypair.random().publicKey();
const issuer = Keypair.random().publicKey();
const expected: ExpectedPayment = {
  relayAccount: relay, anchorAccount: anchor, asset: { code: "SRT", issuer },
  amount: "10", memoType: "text", memo: "abc123",
};
const tx = (o: Partial<HorizonTx> = {}): HorizonTx => ({
  hash: "h", successful: true, source_account: relay, memo_type: "text", memo: "abc123",
  ledger: 1, created_at: "2026-01-01T00:00:00Z", operation_count: 1, ...o,
});
const op = (o: Partial<HorizonOp> = {}): HorizonOp => ({
  type: "payment", source_account: relay, from: relay, to: anchor,
  asset_type: "credit_alphanum4", asset_code: "SRT", asset_issuer: issuer, amount: "10.0000000", ...o,
});

describe("memo validation", () => {
  it("accepts valid and rejects invalid memos", () => {
    expect(validateMemo("text", "a".repeat(28))).toBeNull();
    expect(validateMemo("text", "a".repeat(29))).not.toBeNull();
    expect(validateMemo("text", "é".repeat(15))).not.toBeNull(); // 30 bytes
    expect(validateMemo("id", "18446744073709551615")).toBeNull();
    expect(validateMemo("id", "18446744073709551616")).not.toBeNull();
    expect(validateMemo("id", "-1")).not.toBeNull();
    expect(validateMemo("hash", Buffer.alloc(32, 1).toString("base64"))).toBeNull();
    expect(validateMemo("hash", Buffer.alloc(31, 1).toString("base64"))).not.toBeNull();
  });
});

describe("amount validation", () => {
  it("enforces precision and positivity", () => {
    expect(AmountSchema.safeParse("1.2345678").success).toBe(true);
    expect(AmountSchema.safeParse("1.23456789").success).toBe(false);
    expect(AmountSchema.safeParse("0").success).toBe(false);
    expect(AmountSchema.safeParse("1e3").success).toBe(false);
    expect(AmountSchema.safeParse("-1").success).toBe(false);
  });
});

describe("SEP-24 instruction schema", () => {
  const good = { id: "x", kind: "withdrawal", status: "pending_user_transfer_start", amount_in: "5",
    withdraw_anchor_account: anchor, withdraw_memo: "m1", withdraw_memo_type: "text" };
  it("accepts well-formed instructions", () => expect(Sep24PaymentInstructionsSchema.safeParse(good).success).toBe(true));
  it("rejects contract address as anchor account", () =>
    expect(Sep24PaymentInstructionsSchema.safeParse({ ...good, withdraw_anchor_account: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC" }).success).toBe(false));
  it("rejects bad memo for type", () =>
    expect(Sep24PaymentInstructionsSchema.safeParse({ ...good, withdraw_memo_type: "id", withdraw_memo: "abc" }).success).toBe(false));
});

describe("verifyRelayPayment", () => {
  it("accepts an exact match", () => expect(verifyRelayPayment(tx(), [op()], expected).ok).toBe(true));
  const cases: [string, HorizonTx, HorizonOp[], string][] = [
    ["failed tx", tx({ successful: false }), [op()], "TX_NOT_SUCCESSFUL"],
    ["wrong source", tx({ source_account: anchor }), [op()], "WRONG_SOURCE"],
    ["extra operation", tx({ operation_count: 2 }), [op(), op()], "UNEXPECTED_OPERATIONS"],
    ["wrong op type", tx(), [op({ type: "create_account" })], "WRONG_OPERATION"],
    ["wrong destination", tx(), [op({ to: relay })], "WRONG_DESTINATION"],
    ["wrong asset code", tx(), [op({ asset_code: "USDC" })], "WRONG_ASSET"],
    ["wrong issuer", tx(), [op({ asset_issuer: relay })], "WRONG_ASSET"],
    ["native asset", tx(), [op({ asset_type: "native" })], "WRONG_ASSET"],
    ["wrong amount", tx(), [op({ amount: "10.0000001" })], "WRONG_AMOUNT"],
    ["wrong memo", tx({ memo: "abc124" }), [op()], "WRONG_MEMO"],
    ["wrong memo type", tx({ memo_type: "id", memo: "123" }), [op()], "WRONG_MEMO_TYPE"],
    ["no memo", tx({ memo_type: "none", memo: undefined }), [op()], "WRONG_MEMO_TYPE"],
  ];
  it.each(cases)("rejects %s", (_n, t, o, code) => {
    const r = verifyRelayPayment(t, o, expected);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(code);
  });
});

const ORIGIN = "https://testanchor.stellar.org";
describe("allowlistedFetch", () => {
  it("rejects non-allowlisted origins and http", async () => {
    await expect(allowlistedFetch("https://evil.example/x", { allowedOrigins: [ORIGIN] })).rejects.toBeInstanceOf(DisallowedOriginError);
    await expect(allowlistedFetch("http://testanchor.stellar.org/x", { allowedOrigins: [ORIGIN] })).rejects.toBeInstanceOf(DisallowedOriginError);
  });
  it("never delegates redirects to the platform (manual handling so every hop is re-checked)", async () => {
    let seen: RequestInit | undefined;
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => { seen = init; return new Response("ok"); }) as typeof fetch;
    await allowlistedFetch("https://testanchor.stellar.org/a", { fetchImpl, allowedOrigins: [ORIGIN] });
    expect(seen?.redirect).toBe("manual");
  });
  it("follows a GET redirect only while it stays on the allowlist", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (u: URL) => {
      seen.push(String(u));
      return u.pathname === "/a" ? new Response(null, { status: 301, headers: { location: "/b" } }) : new Response("done");
    }) as unknown as typeof fetch;
    const r = await allowlistedFetch("https://testanchor.stellar.org/a", { fetchImpl, allowedOrigins: [ORIGIN] });
    expect(r).toMatchObject({ status: 200, text: "done", redirects: 1 }); expect(seen).toEqual(["https://testanchor.stellar.org/a", "https://testanchor.stellar.org/b"]);
  });
  it("refuses a redirect that leaves the allowlist and says where it pointed (SSRF boundary intact)", async () => {
    const fetchImpl = (async () => new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } })) as unknown as typeof fetch;
    const err = await allowlistedFetch("https://testanchor.stellar.org/a", { fetchImpl, allowedOrigins: [ORIGIN] }).catch((e) => e);
    expect(err).toBeInstanceOf(AnchorFetchError); expect(err.kind).toBe("redirect"); expect(err.info.redirectTo).toBe("https://evil.example/steal"); expect(err.message).toMatch(/not allowlisted/);
  });
  it("never redirects a POST (a replayed body or token could leak)", async () => {
    let calls = 0;
    const fetchImpl = (async () => { calls++; return new Response(null, { status: 307, headers: { location: "/elsewhere" } }); }) as unknown as typeof fetch;
    const err = await allowlistedFetch("https://testanchor.stellar.org/a", { fetchImpl, allowedOrigins: [ORIGIN], init: { method: "POST", body: "x" } }).catch((e) => e);
    expect(err.kind).toBe("redirect"); expect(calls).toBe(1);
  });
  it("drops Authorization when a redirect crosses to another allowlisted origin", async () => {
    const other = "https://interactive.anchor.example"; const auth: (string | null)[] = [];
    const fetchImpl = (async (u: URL, init?: RequestInit) => {
      auth.push(new Headers(init?.headers).get("authorization"));
      return u.host === "testanchor.stellar.org" ? new Response(null, { status: 302, headers: { location: `${other}/x` } }) : new Response("ok");
    }) as unknown as typeof fetch;
    await allowlistedFetch("https://testanchor.stellar.org/a", { fetchImpl, allowedOrigins: [ORIGIN, other], init: { headers: { authorization: "Bearer secret" } } });
    expect(auth).toEqual(["Bearer secret", null]);
  });
  it("stops redirect loops", async () => {
    const fetchImpl = (async () => new Response(null, { status: 302, headers: { location: "/loop" } })) as unknown as typeof fetch;
    const err = await allowlistedFetch("https://testanchor.stellar.org/loop", { fetchImpl, allowedOrigins: [ORIGIN] }).catch((e) => e);
    expect(err.kind).toBe("redirect"); expect(err.message).toMatch(/too many/);
  });
});
