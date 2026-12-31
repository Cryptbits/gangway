/**
 * Same-origin fee sponsor speaking the smart-account-kit relayer protocol: POST {func, auth} -> {success, hash}.
 * Replaces the third-party demo proxy, whose origin allowlist rejects every browser origin but its own demo site.
 */
import { Asset, Keypair } from "@stellar/stellar-sdk";
import { handler, optionsHandler } from "../../../server/http/handler";
import { loadEnv } from "../../../server/config/environment";
import { loadAnchors } from "../../../server/config/anchors";
import { logger } from "../../../server/observability/logger";
import { checkSponsoredCall } from "../../../server/relayer/policy";
import { sdkRpc, submitSponsored } from "../../../server/relayer/sponsor";
import { feePayer } from "../../../server/relayer/fee-payer";
import { SMART_ACCOUNT_TESTNET, TESTNET_PASSPHRASE } from "../../../shared/constants";
import { GangwayError } from "../../../domain/errors/errors";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = handler("relayer", async ({ body }) => {
  try {
    const env = loadEnv();
    const tokens = new Set<string>([SMART_ACCOUNT_TESTNET.nativeTokenSac]);
    for (const a of loadAnchors()) for (const x of a.assets) tokens.add(new Asset(x.code, x.issuer).contractId(TESTNET_PASSPHRASE));
    const call = checkSponsoredCall(body, {
      accountWasmHash: process.env.NEXT_PUBLIC_SMART_ACCOUNT_WASM_HASH || SMART_ACCOUNT_TESTNET.accountWasmHash,
      tokenContracts: tokens,
    });
    const payer: Keypair = feePayer();
    const { hash } = await submitSponsored(call, {
      rpc: sdkRpc(env.STELLAR_SOROBAN_RPC_URL),
      feePayer: payer,
      fund: async (id) => {
        const r = await fetch(`${env.FRIENDBOT_URL}?addr=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(30_000) });
        if (!r.ok && r.status !== 400) throw new GangwayError("BAD_REQUEST", `Friendbot could not fund the fee payer (HTTP ${r.status})`);
      },
    });
    logger.info("relayer.submitted", { kind: call.kind, hash });
    return { success: true, hash };
  } catch (e) {
    // The kit reads `error` as a string, so failures are returned in the relayer's own shape.
    const message = (e instanceof Error ? e.message : String(e)).replace(/[^\x20-\x7E]/g, "").slice(0, 300);
    logger.warn("relayer.refused", { error: message });
    return { success: false, error: message };
  }
});
export const OPTIONS = optionsHandler;
