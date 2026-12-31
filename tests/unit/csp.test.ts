import { describe, it, expect } from "vitest";
import config, { KIT_TESTNET_INDEXER_ORIGIN } from "../../next.config";
import { DEFAULT_INDEXER_URLS } from "smart-account-kit";

describe("Content-Security-Policy", () => {
  it("allows exactly the indexer origin the installed kit actually uses (guards against a kit upgrade changing it)", async () => {
    const kitUrl = (DEFAULT_INDEXER_URLS as Record<string, string>)["Test SDF Network ; September 2015"];
    expect(new URL(kitUrl!).origin).toBe(KIT_TESTNET_INDEXER_ORIGIN);
    const csp = (await config.headers!())[0]!.headers.find((h) => h.key === "Content-Security-Policy")!.value;
    expect(csp).toContain(`connect-src 'self' ${KIT_TESTNET_INDEXER_ORIGIN}`);
    expect(csp).toContain("frame-ancestors 'none'"); expect(csp).not.toMatch(/connect-src[^;]*\*/);   // no wildcard connects
  });
});
