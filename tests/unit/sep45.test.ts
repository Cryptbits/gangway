import { describe, it, expect } from "vitest";
import { Keypair, Networks } from "@stellar/stellar-sdk";
import { validateSep45Challenge, type Sep45Expectations } from "../../src/protocol/sep45-challenge";
import { decodeAuthEntries, encodeAuthEntries } from "../../src/protocol/auth-entries";
import { makeChallenge, CLIENT_C, WEB_AUTH_CONTRACT, invocation } from "../fixtures/sep45";

const server = Keypair.random();
const exp: Sep45Expectations = {
  clientAccount: CLIENT_C, homeDomain: "anchor.example", webAuthDomain: "anchor.example",
  webAuthContractId: WEB_AUTH_CONTRACT, serverSigningKey: server.publicKey(),
  networkPassphrase: Networks.TESTNET, checkServerSignature: true, currentLedger: 100,
};

describe("SEP-45 challenge validation (fixtures)", () => {
  it("round-trips the entry vector codec", async () => {
    const { b64 } = await makeChallenge({ server });
    expect(encodeAuthEntries(decodeAuthEntries(b64))).toBe(b64);
  });
  it.each([true, false])("accepts a correct challenge (authV2=%s)", async (authV2) => {
    const { b64 } = await makeChallenge({ server, authV2 });
    const v = validateSep45Challenge(b64, exp);
    expect(v.nonce).toBe("777");
    expect(v.entries).toHaveLength(2);
  });
  const rejects: [string, () => Promise<string>, Partial<Sep45Expectations>?][] = [
    ["wrong account", async () => (await makeChallenge({ server, overrides: { account: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } })).b64],
    ["wrong home_domain", async () => (await makeChallenge({ server, overrides: { home_domain: "evil.example" } })).b64],
    ["wrong web_auth_domain", async () => (await makeChallenge({ server, overrides: { web_auth_domain: "evil.example" } })).b64],
    ["wrong server account arg", async () => (await makeChallenge({ server, overrides: { web_auth_domain_account: Keypair.random().publicKey() } })).b64],
    ["unexpected client_domain", async () => (await makeChallenge({ server, overrides: { client_domain: "x.example" } })).b64],
    ["wrong contract", async () => (await makeChallenge({ server, contract: CLIENT_C })).b64],
    ["sub-invocations", async () => (await makeChallenge({ server, subs: [invocation({ a: "b" })] })).b64],
    ["expired", async () => (await makeChallenge({ server, expiry: 50 })).b64],
    ["signed by a different key", async () => (await makeChallenge({ server: Keypair.random() })).b64, {}],
    ["forged server signature", async () => (await makeChallenge({ server, forgedSignature: true })).b64],
    ["garbage", async () => "AAAA"],
  ];
  it.each(rejects)("rejects %s", async (_n, build, over) => {
    const b64 = await build();
    // the 'different key' case builds args for its own key, so it also fails the web_auth_domain_account check
    expect(() => validateSep45Challenge(b64, { ...exp, ...over })).toThrow();
  });
  it("requires a signed client entry when asked (token step)", async () => {
    const { b64 } = await makeChallenge({ server });
    expect(() => validateSep45Challenge(b64, { ...exp, requireClientSignature: true })).toThrow(/not signed/);
  });
});
