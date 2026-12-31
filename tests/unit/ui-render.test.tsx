// Server-renders each real screen from state FIXTURES (not network evidence) to prove every state has a working screen
// and that the UI says only what the state supports. Real behaviour is verified against Testnet, not here.
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { FlowController, FlowState, WithdrawalView } from "../../src/client/flow/controller";
import type { OperationView } from "../../src/server/withdrawals/withdrawal-service";
import { STATES, type WithdrawalState } from "../../src/domain/state-machine/withdrawal-state";
import { ProductView } from "../../src/components/product";
import { WithdrawalFlow } from "../../src/components/withdraw-flow";
import { WalletPanel } from "../../src/components/wallet-panel";
import { ActivityTab } from "../../src/components/activity";
import { short } from "../../src/client/format";

const WALLET = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const ISSUER = "GCDNJUBQSX7AJWLJACMJ7I4BC3Z47BQUTMHEICZLE6MU4KQBRYG5JY6B";
const ANCHOR_ACCT = "GBXFXNDLV4LSWA4VB7YIL5GBD7BVNR22SGBTDKMO2SBZZHDXSKZYCP7L";
const RELAY = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CEEAXISWP4KSWE3NEFC3GDHBDHABC";
const flow = new Proxy({}, { get: () => () => undefined }) as unknown as FlowController;
const H = "ab".repeat(32);

const ok = { status: "confirmed", detail: "ok" };
const caps = { anchorId: "sdf", displayName: "SDF Test Anchor", homeDomain: "testanchor.stellar.org", network: "yes", toml: ok, sep24: { supported: "yes", evidence: ok }, auth: { sep10: { supported: "unknown", evidence: { status: "inconclusive", detail: "x" } }, sep45: { supported: "yes", evidence: ok } }, assets: [{ code: "SRT", issuer: ISSUER, configured: true, inToml: "yes", withdrawEnabled: "yes", limits: { min: 1, max: 500 } }] };
const base = (over: Partial<FlowState> = {}): FlowState => ({
  boot: "ready", resumable: [], operations: [], balances: { srt: "120.0000000", xlm: "9.9000000", loading: false, sacDeployed: true, byAsset: { [`SRT:${ISSUER}`]: "120.0000000" } },
  cfg: { anchorId: "sdf", assetCode: "SRT", explorerBase: "https://stellar.expert/explorer/testnet" } as FlowState["cfg"],
  anchors: [{ id: "sdf", homeDomain: "testanchor.stellar.org", assets: [{ code: "SRT", issuer: ISSUER }] }], choice: { anchorId: "sdf", assetCode: "SRT" },
  network: { status: "online", ledger: 1234567 }, anchor: { status: "ready", reasons: [], caps: caps as never }, wallet: { phase: "ready", contractId: WALLET, credentialId: "cred" }, ...over,
});
const ins = { anchorTransactionId: "a1", anchorAccount: ANCHOR_ACCT, amount: "25.0000000", memoType: "id", memo: "424242", asset: { code: "SRT", issuer: ISSUER }, amountDiffersFromRequest: false, validatedAt: "x" };
const op = (state: WithdrawalState, over: Partial<OperationView> = {}): OperationView => ({ operationId: "op1", operationToken: "t", state, instructions: ins as never, evidence: {}, history: [], relayExposed: false, message: "m", ...over });
const wd = (state: WithdrawalState, over: Partial<WithdrawalView> = {}): WithdrawalView => ({ op: op(state), amount: "25", relay: RELAY, recoveryAcked: true, timeline: [], needsReauth: false, ...over });
const product = (s: FlowState) => renderToStaticMarkup(<ProductView state={s} flow={flow} />);
const wdHtml = (w: WithdrawalView) => renderToStaticMarkup(<WithdrawalFlow state={base({ withdrawal: w })} flow={flow} />);

describe("welcome", () => {
  const out = base({ wallet: { phase: "none" } });
  it("leads with the product promise and offers create and connect", () => {
    const h = product(out);
    for (const s of ["Withdraw from your passkey wallet.", "Create passkey wallet", "Connect existing wallet", "How withdrawals work", "Why a temporary relay is used"]) expect(h, s).toContain(s);
    expect(h).not.toMatch(/security audited/i);
  });
  it("shows live network status and never claims the anchor is ready unless it is", () => {
    expect(product(out)).not.toContain("Anchor status"); // welcome shows the anchor only when it needs attention
    expect(product(base({ wallet: { phase: "none" }, anchor: { status: "checking", reasons: [] } }))).not.toContain("status-good\">Verified");
    expect(product(base({ wallet: { phase: "none" }, network: { status: "offline" } }))).toContain("Disconnected");
  });
  it("a pending deployment is recoverable, not presented as a created wallet", () => {
    const h = product(base({ wallet: { phase: "pending_deployment", contractId: WALLET, credentialId: "c" } }));
    expect(h).toContain("Complete wallet setup"); expect(h).toContain("Complete setup"); expect(h).not.toContain("Create passkey wallet");
  });
  it("an unreachable anchor shows the real cause and remediation, not a generic failure", () => {
    const h = product(base({ wallet: { phase: "none" }, anchor: { status: "unreachable", reasons: [], error: { code: "ANCHOR_UNREACHABLE", title: "Can't reach the anchor", message: "Could not reach the anchor (tls: UNABLE_TO_GET_ISSUER_CERT_LOCALLY)", hint: "use NODE_OPTIONS=--use-system-ca", retryable: true } } }));
    expect(h).toContain("UNABLE_TO_GET_ISSUER_CERT_LOCALLY"); expect(h).toContain("use-system-ca"); expect(h).toContain("Unavailable");
  });
  it("lists what was actually checked, with PASS/FAIL taken from the evidence", () => {
    const bad = { ...caps, sep24: { supported: "unknown", evidence: { status: "http_failure", detail: "SEP-24 /info returned HTTP 503" } }, auth: { ...caps.auth, sep45: { supported: "unknown", evidence: { status: "inconclusive", detail: "advertised only" } } } };
    const h = product(base({ wallet: { phase: "none" }, anchor: { status: "degraded", reasons: ["Hosted withdrawals (SEP-24) aren't confirmed: SEP-24 /info returned HTTP 503"], caps: bad as never } }));
    expect(h).toContain("Verification details"); expect(h).toContain("HTTP 503");
    expect(h).toMatch(/st ok">Pass<\/span><span><strong>stellar.toml/); expect(h).toMatch(/st no">Fail<\/span><span><strong>Hosted withdrawals/); expect(h).toMatch(/st mid">Untested<\/span><span><strong>Passkey sign-in/);
  });
  it("shows loading and fatal states", () => {
    expect(product(base({ boot: "loading" }))).toContain("Loading Gangway");
    expect(product(base({ boot: "fatal", fatal: { code: "X", title: "Gangway isn’t configured", message: "NEXT_PUBLIC_ANCHOR_ID is missing", retryable: false } }))).toContain("NEXT_PUBLIC_ANCHOR_ID is missing");
  });
});

describe("signed-in app", () => {
  it("shows the real wallet in the header and real balances in the form", () => {
    const h = product(base());
    expect(h).toContain(short(WALLET, 4, 4)); expect(h).toContain("Choose an asset and amount"); expect(h).toContain("120.00"); expect(h).toContain("Limits 1 to 500 SRT"); expect(h).toContain("Continue with passkey");
  });
  it("an empty wallet gets an honest empty state with an in-app funding button", () => {
    const h = product(base({ balances: { srt: "0.0000000", xlm: "9.9", loading: false, byAsset: {} } }));
    expect(h).toContain("Add test SRT to this wallet"); expect(h).toContain("Get 10 test SRT"); expect(h).not.toContain("npm run");
  });
  it("withdrawing is blocked, with the reason, while the anchor isn't verified", () => {
    const h = product(base({ anchor: { status: "degraded", reasons: ["SRT doesn't match the anchor's published asset list."], caps: caps as never } }));
    expect(h).toContain("Withdrawals unavailable"); expect(h).toMatch(/<button[^>]*disabled[^>]*>(<svg.*?<\/svg>)?Continue with passkey/);
  });
  it("wallet tab shows every configured asset, XLM, the address and live network status", () => {
    const h = renderToStaticMarkup(<WalletPanel state={base()} flow={flow} />);
    for (const s of ["SRT", "XLM", "120.00", "9.90", WALLET, "Stellar Testnet", "1,234,567", "Disconnect"]) expect(h, s).toContain(s);
  });
  it("activity: honest empty state, and unfinished operations are called out", () => {
    expect(renderToStaticMarkup(<ActivityTab state={base()} flow={flow} onStart={() => undefined} />)).toContain("No withdrawals recorded");
    const o = { id: "o", wallet: WALLET, assetCode: "SRT", state: "RELAY_FUNDED", updatedAt: "2026-12-26T00:00:00Z", timeline: [{ at: "2026-12-26T00:00:00Z", event: "relay.funded", txHash: H }] };
    const h = renderToStaticMarkup(<ActivityTab state={base({ operations: [o as never] })} flow={flow} onStart={() => undefined} />);
    expect(h).toContain("1 unfinished withdrawal"); expect(h).toContain("Relay funded");
  });
  it("activity only lists this wallet's operations", () => {
    const o = { id: "o", wallet: "CSOMEOTHERWALLET", assetCode: "SRT", state: "COMPLETE", updatedAt: "2026-12-26T00:00:00Z", timeline: [] };
    expect(renderToStaticMarkup(<ActivityTab state={base({ operations: [o as never] })} flow={flow} onStart={() => undefined} />)).toContain("No withdrawals recorded");
  });
});

describe("withdrawal screens", () => {
  it("every one of the state machine's states renders without throwing", () => { for (const s of STATES) expect(() => wdHtml(wd(s)), s).not.toThrow(); });
  it("shows the recovery code only before the user acknowledges it, and gates continue on a checkbox", () => {
    const before = wdHtml(wd("ANCHOR_WITHDRAWAL_CREATED", { recoveryAcked: false, recoveryCode: "ABCD-EFGH-1234" }));
    expect(before).toContain("ABCD-EFGH-1234"); expect(before).toMatch(/<button[^>]*disabled[^>]*>Continue to the anchor/);
    expect(wdHtml(wd("ANCHOR_WITHDRAWAL_CREATED"))).not.toContain("ABCD-EFGH-1234");
  });
  it("review displays EXACTLY the validated instructions in full and requires acknowledgement", () => {
    const h = wdHtml(wd("USER_REVIEW_REQUIRED"));
    for (const must of [ANCHOR_ACCT, ISSUER, "424242", "Memo (id, required)", "25.00", "SRT", "Stellar Testnet", short(RELAY, 6, 6)]) expect(h, must).toContain(must);
    expect(h).toMatch(/<button[^>]*disabled[^>]*>(<svg.*?<\/svg>)?Approve and pay/);
  });
  it("warns loudly when the anchor changed the amount", () => expect(wdHtml(wd("USER_REVIEW_REQUIRED", { op: op("USER_REVIEW_REQUIRED", { instructions: { ...ins, amountDiffersFromRequest: true } as never }) }))).toContain("The anchor changed the amount"));
  it("an on-chain payment is NEVER presented as a completed withdrawal", () => {
    for (const s of ["ANCHOR_PAYMENT_CONFIRMED", "ANCHOR_PROCESSING", "SWEPT"] as const) {
      const h = wdHtml(wd(s, { op: op(s, { evidence: { fundingTxHash: "11".repeat(32), paymentTxHash: H } }) }));
      expect(h, s).toContain("An on-chain payment isn’t a completed withdrawal"); expect(h, s).not.toContain("Withdrawal complete");
    }
  });
  it("completion is shown only for COMPLETE, with every transaction linked", () => {
    const h = wdHtml(wd("COMPLETE", { op: op("COMPLETE", { evidence: { fundingTxHash: "11".repeat(32), paymentTxHash: H, sweepTxHash: "22".repeat(32) } }) }));
    expect(h).toContain("Withdrawal complete"); for (const t of ["11".repeat(32), H, "22".repeat(32)]) expect(h).toContain(`/tx/${t}`);
    for (const s of STATES.filter((x) => x !== "COMPLETE")) expect(wdHtml(wd(s)), s).not.toContain("The anchor reports this withdrawal as completed");
  });
  it("the progress rail reflects the state and links evidence", () => {
    const h = wdHtml(wd("ANCHOR_PROCESSING", { op: op("ANCHOR_PROCESSING", { evidence: { fundingTxHash: "11".repeat(32), paymentTxHash: H } }) }));
    expect(h).toContain("Pay the anchor"); expect(h).toContain("is-done"); expect(h).toContain("is-active"); expect(h).toContain(`/tx/${H}`);
  });
  it("the return of funds needs its own explicit confirmation: no confirm button until a preview exists", () => {
    const before = wdHtml(wd("SWEEP_REVIEW_REQUIRED")); expect(before).toContain("Review the return"); expect(before).not.toContain("to my wallet</button>");
    const preview = wdHtml(wd("SWEEP_REVIEW_REQUIRED", { sweepPreview: { amount: "3.5000000" } }));
    expect(preview).toContain("Return 3.50 SRT to my wallet"); expect(preview).toContain(WALLET); expect(preview).toContain("can only return this asset to your wallet");
  });
  it("a failed payment offers retry (idempotent) and the safe alternative", () => { const h = wdHtml(wd("PAYMENT_FAILED")); expect(h).toContain("Retry the payment"); expect(h).toContain("Return funds to my wallet instead"); });
  it("missing recovery material is stated plainly", () => expect(wdHtml(wd("RECOVERY_MATERIAL_MISSING"))).toContain("never held the relay"));
  it("surfaces errors with a retry and asks for re-auth when the anchor session is gone", () => {
    const h = wdHtml(wd("ANCHOR_PAYMENT_CONFIRMED", { needsReauth: true, error: { code: "X", title: "The network hasn't shown that transaction yet", message: "retry soon", retryable: true } }));
    expect(h).toContain("Sign in with passkey"); expect(h).toContain("The network hasn&#x27;t shown that transaction yet");
  });
  it("busy states announce progress politely to assistive tech", () => expect(wdHtml(wd("USER_REVIEW_REQUIRED", { busy: "Approve the transfer to the relay with your passkey…" }))).toMatch(/role="status"[^>]*aria-live="polite"/));
});

describe("REGRESSION: withdrawal still starting, the anchor has not created it yet", () => {
  const starting = { op: undefined, amount: "10", relay: "", recoveryAcked: false, timeline: [], needsReauth: false, busy: "Sign in to the anchor with your passkey…" } as unknown as WithdrawalView;
  it("shows the progress message instead of crashing", () => {
    expect(wdHtml(starting)).toContain("Sign in to the anchor");
    expect(() => renderToStaticMarkup(<ActivityTab state={base({ withdrawal: starting, operations: [{ id: "x", state: "DRAFT", assetCode: "SRT", timeline: [], updatedAt: "2026-12-31T00:00:00Z" } as never] })} flow={flow} onStart={() => undefined} />)).not.toThrow();
  });
});
