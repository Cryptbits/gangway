import { GangwayError } from "../../domain/errors/errors";

/** The subset of a smart-account context rule that rule selection needs (the kit's `ContextRule` satisfies it). */
export interface RuleLike {
  id: number;
  context_type: { tag: string; values?: readonly unknown[] | void };
  valid_until?: number | null | undefined;
}

/**
 * Chooses the context rule an authorisation is signed under. The smart account validates ONLY the rule whose id is
 * committed into the signed digest, and the kit refuses to sign without explicit ids, so this must be deliberate.
 *
 * A rule is eligible if it is not expired and is either the wallet's Default rule or a rule scoped to exactly this
 * contract. A scoped rule beats the Default fallback (it may carry policies the Default rule lacks); among equals the
 * lowest id wins so the choice is deterministic. Never guesses: with no eligible rule it throws.
 */
export function pickContextRuleIds(rules: readonly RuleLike[], callContract: string, currentLedger: number): number[] {
  const live = rules.filter((r) => r.valid_until == null || r.valid_until >= currentLedger);
  const scoped = live.filter((r) => r.context_type.tag === "CallContract" && Array.isArray(r.context_type.values) && r.context_type.values[0] === callContract);
  const fallback = live.filter((r) => r.context_type.tag === "Default");
  const pool = (scoped.length ? scoped : fallback).slice().sort((a, b) => a.id - b.id);
  const chosen = pool[0];
  if (!chosen) throw new GangwayError("UNAUTHENTICATED", "This wallet has no active rule that lets it sign in to the anchor.", { hint: "The wallet's default rule may have been removed or expired. Create a new wallet." });
  return [chosen.id];
}
