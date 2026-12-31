import { describe, it, expect } from "vitest";
import { IndexedDBStorage } from "smart-account-kit";
import { createKit } from "../../src/client/wallet/smart-account";
import type { PublicConfig } from "../../src/client/config";

describe("createKit", () => {
  it("REGRESSION: uses durable IndexedDB storage (the kit's default MemoryStorage loses credentials, pending deployments and the session on reload)", () => {
    const cfg = { rpcUrl: "https://rpc.example", networkPassphrase: "Test SDF Network ; September 2015", accountWasmHash: "ab".repeat(32), webauthnVerifier: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC", relayerUrl: "https://relayer.example", horizonUrl: "https://horizon.example" } as unknown as PublicConfig;
    const kit = createKit(cfg) as unknown as { storage: unknown };
    expect(kit.storage).toBeInstanceOf(IndexedDBStorage);
  });
});
