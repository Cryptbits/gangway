import { StrKey, Transaction, WebAuth } from "@stellar/stellar-sdk";

export class Sep10ChallengeError extends Error {
  readonly code = "CHALLENGE_INVALID";
}

export interface Sep10Expectations {
  clientAccount: string; // G...
  homeDomain: string;
  webAuthDomain: string;
  serverSigningKey: string;
  networkPassphrase: string;
}

/** SEP-10 challenge validation (classic G accounts only). Uses the SDK's reviewed implementation. */
export function validateSep10Challenge(challengeXdr: string, exp: Sep10Expectations): Transaction {
  if (!StrKey.isValidEd25519PublicKey(exp.clientAccount)) throw new Sep10ChallengeError("Client account must be a G address");
  try {
    const { tx, clientAccountID } = WebAuth.readChallengeTx(
      challengeXdr, exp.serverSigningKey, exp.networkPassphrase, exp.homeDomain, exp.webAuthDomain,
    );
    if (clientAccountID !== exp.clientAccount) throw new Sep10ChallengeError("Challenge account mismatch");
    return tx as Transaction;
  } catch (e) {
    if (e instanceof Sep10ChallengeError) throw e;
    throw new Sep10ChallengeError("Challenge failed validation");
  }
}
