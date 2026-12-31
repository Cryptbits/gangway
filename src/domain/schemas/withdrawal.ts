import { Buffer } from "buffer";
import { z } from "zod";
import { StrKey } from "@stellar/stellar-sdk";

export const MemoTypeSchema = z.enum(["text", "id", "hash"]);
export type MemoType = z.infer<typeof MemoTypeSchema>;

/** Stellar amounts: positive, at most 7 decimal places, no exponent. */
export const AmountSchema = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,18})(?:\.\d{1,7})?$/, "invalid amount format")
  .refine((s) => Number(s) > 0, "amount must be > 0");

const U64_MAX = 18446744073709551615n;

export function validateMemo(type: MemoType, value: string): string | null {
  switch (type) {
    case "text":
      return new TextEncoder().encode(value).length <= 28 && value.length > 0
        ? null
        : "text memo must be 1-28 bytes";
    case "id":
      if (!/^(0|[1-9]\d*)$/.test(value)) return "id memo must be an unsigned integer";
      return BigInt(value) <= U64_MAX ? null : "id memo exceeds uint64";
    case "hash": {
      if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) return "hash memo must be base64 of 32 bytes";
      return Buffer.from(value, "base64").length === 32 ? null : "hash memo must decode to 32 bytes";
    }
  }
}

const GAccount = z.string().refine((s) => StrKey.isValidEd25519PublicKey(s), "not a valid G address");

/**
 * Normalised SEP-24 withdrawal transaction once the anchor has asked for the
 * on-chain payment (status pending_user_transfer_start). Field names follow SEP-24.
 */
export const Sep24PaymentInstructionsSchema = z
  .object({
    id: z.string().min(1),
    kind: z.literal("withdrawal"),
    status: z.literal("pending_user_transfer_start"),
    amount_in: AmountSchema,
    withdraw_anchor_account: GAccount,
    withdraw_memo: z.string().min(1),
    withdraw_memo_type: MemoTypeSchema,
  })
  .superRefine((v, ctx) => {
    const err = validateMemo(v.withdraw_memo_type, v.withdraw_memo);
    if (err) ctx.addIssue({ code: "custom", path: ["withdraw_memo"], message: err });
  });
export type Sep24PaymentInstructions = z.infer<typeof Sep24PaymentInstructionsSchema>;

const CAccount = z.string().refine((s) => StrKey.isValidContract(s), "not a valid C address");
export const AssetRefSchema = z.object({
  code: z.string().regex(/^[A-Za-z0-9]{1,12}$/),
  issuer: GAccount,
});

/** Instructions after full syntactic + semantic validation. This is what the relay payment must match exactly. */
export const PaymentInstructionsSchema = z.object({
  anchorTransactionId: z.string().min(1).max(128),
  anchorAccount: GAccount,
  amount: AmountSchema,
  memoType: MemoTypeSchema,
  memo: z.string().min(1),
  asset: AssetRefSchema,
  deadline: z.string().optional(),            // ISO-8601, from user_action_required_by
  moreInfoUrl: z.string().optional(),
  amountDiffersFromRequest: z.boolean(),
  validatedAt: z.string(),
}).superRefine((v, ctx) => {
  const err = validateMemo(v.memoType, v.memo);
  if (err) ctx.addIssue({ code: "custom", path: ["memo"], message: err });
});
export type PaymentInstructions = z.infer<typeof PaymentInstructionsSchema>;

export const WalletAddressSchema = CAccount;
export const RelayAddressSchema = GAccount;
