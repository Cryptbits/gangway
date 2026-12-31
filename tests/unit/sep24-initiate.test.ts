import { describe, it, expect } from "vitest";
import { loadAnchors } from "../../src/server/config/anchors";
import { AnchorHttp } from "../../src/server/anchors/anchor-client";
import { initiateWithdrawal } from "../../src/server/protocols/sep24";
import { envSource, issuer } from "../fixtures/world";

const anchor = loadAnchors(envSource())[0]!;
const RELAY = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CEEAXISWP4KSWE3NEFC3GDHBDHABC";
const args = { asset: { code: "SRT", issuer: issuer }, amount: "25", relayAccount: RELAY, allowedInteractiveOrigins: anchor.allowedOrigins };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
const OK = { type: "interactive_customer_info_needed", id: "tx-1", url: "https://anchor.example/sep24/webapp?x=1" };

function run(handler: (form: FormData, n: number) => Response) {
  const bodies: FormData[] = [];
  const f = (async (_u: URL, init?: RequestInit) => { const form = init?.body as FormData; bodies.push(form); return handler(form, bodies.length); }) as unknown as typeof fetch;
  return { bodies, call: () => initiateWithdrawal(new AnchorHttp(anchor, f), "https://anchor.example/sep24", "jwt", args) };
}
describe("initiateWithdrawal account handling", () => {
  it("normally names the relay as the payment source and does not fall back", async () => {
    const r = run(() => json(OK)); const out = await r.call();
    expect(r.bodies).toHaveLength(1); expect(r.bodies[0]!.get("account")).toBe(RELAY); expect(out.accountParamOmitted).toBe(false);
  });
  it("retries ONCE without `account` when the anchor's rejection names the account, and reports it", async () => {
    const r = run((form) => (form.has("account") ? json({ error: "account does not match the authenticated account" }, 400) : json(OK)));
    const out = await r.call();
    expect(r.bodies).toHaveLength(2); expect(r.bodies[1]!.has("account")).toBe(false); expect(out).toMatchObject({ anchorTransactionId: "tx-1", accountParamOmitted: true });
  });
  it("does NOT retry for unrelated rejections (the user sees the anchor's real reason)", async () => {
    const r = run(() => json({ error: "amount below minimum" }, 400));
    expect(await r.call().catch((e) => e)).toMatchObject({ code: "ANCHOR_REJECTED" }); expect(r.bodies).toHaveLength(1);
  });
  it("a second rejection is surfaced, never looped", async () => {
    const r = run(() => json({ error: "invalid account" }, 400));
    expect(await r.call().catch((e) => e)).toMatchObject({ code: "ANCHOR_REJECTED" }); expect(r.bodies).toHaveLength(2);
  });
});
