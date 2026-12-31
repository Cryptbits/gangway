// The kit's REAL RelayerClient talking to Gangway's REAL route handler (network only is replaced).
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Account } from "@stellar/stellar-sdk";
import { RelayerClient } from "smart-account-kit";

vi.mock("../../src/server/relayer/sponsor", async (orig) => {
  const real = await orig<typeof import("../../src/server/relayer/sponsor")>();
  return { ...real, sdkRpc: () => ({ getAccount: async (id: string) => new Account(id, "1"), prepareTransaction: async (t: unknown) => t, sendTransaction: async () => ({ status: "PENDING", hash: "ef".repeat(32) }), getTransaction: async () => ({ status: "SUCCESS" }) }) };
});

beforeAll(() => {
  Object.assign(process.env, {
    APP_URL: "http://localhost:3000", APP_ENV: "test", STELLAR_NETWORK: "testnet", STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
    STELLAR_SOROBAN_RPC_URL: "https://soroban-testnet.stellar.org", STELLAR_HORIZON_URL: "https://horizon-testnet.stellar.org",
    STELLAR_EXPLORER_BASE_URL: "https://stellar.expert/explorer/testnet", FRIENDBOT_URL: "https://friendbot.stellar.org",
    ANCHOR_ALLOWLIST: "sdf-testanchor", ANCHOR_SDF_TESTANCHOR_DOMAIN: "testanchor.stellar.org",
    ANCHOR_SDF_TESTANCHOR_ASSETS: "SRT:GCDNJUBQSX7AJWLJACMJ7I4BC3Z47BQUTMHEICZLE6MU4KQBRYG5JY6B", OPERATION_TOKEN_SECRET: "x".repeat(64),
  });
});
afterEach(() => vi.unstubAllGlobals());

async function connect(origin: string) {
  const { POST } = await import("../../src/app/api/relayer/route");
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => POST(new Request(new URL(url, "http://localhost:3000"), { ...init, headers: { ...init.headers as Record<string, string>, origin } })));
  return new RelayerClient("/api/relayer");
}

describe("kit RelayerClient -> /api/relayer", () => {
  it("returns the hash in the shape the kit expects", async () => {
    const sponsor = await import("../../src/server/relayer/policy");
    const spy = vi.spyOn(sponsor, "checkSponsoredCall").mockReturnValue({ kind: "deploy", func: (await import("@stellar/stellar-sdk")).xdr.HostFunction.hostFunctionTypeUploadContractWasm(Buffer.alloc(1)), auth: [] });
    const r = await (await connect("http://localhost:3000")).send("AAAA", ["AAAA"]);
    expect(r).toMatchObject({ success: true, hash: "ef".repeat(32) });
    spy.mockRestore();
  });
  it("passes a refusal reason through as a readable string", async () => {
    const r = await (await connect("http://localhost:3000")).send("nope", ["nope"]);
    expect(r.success).toBe(false); expect(r.error).toContain("Sponsorship refused");
  });
  it("rejects other websites", async () => {
    const r = await (await connect("https://evil.example")).send("AAAA", ["AAAA"]);
    expect(r.success).toBe(false);
  });
});
