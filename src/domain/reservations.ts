import { roundAmount } from "./units";

/** One planned meal's ingredient needs, in the ingredient's base unit. */
export interface ReservationClaim {
  readonly entryId: string;
  readonly requirements: ReadonlyMap<string, number>;
}

export interface ReservationAllocation {
  readonly entryId: string;
  readonly ingredientId: string;
  /** What the meal needs. */
  readonly required: number;
  /** How much of the pantry this meal actually gets. */
  readonly reserved: number;
}

/**
 * Greedy, chronological allocation. Each meal takes as much of the remaining
 * unreserved stock as it needs; later meals see what is left. A meal can be
 * fully reserved, partly reserved, or not reserved at all.
 */
export function allocateReservations(
  claims: readonly ReservationClaim[],
  balances: ReadonlyMap<string, number>,
): ReservationAllocation[] {
  const available = new Map<string, number>();
  for (const [ingredientId, amount] of balances) {
    available.set(ingredientId, Math.max(0, roundAmount(amount)));
  }

  const allocations: ReservationAllocation[] = [];

  for (const claim of claims) {
    for (const [ingredientId, amount] of claim.requirements) {
      const required = roundAmount(amount);
      if (required <= 0) continue;

      const left = Math.max(0, available.get(ingredientId) ?? 0);
      const reserved = roundAmount(Math.min(left, required));

      allocations.push({ entryId: claim.entryId, ingredientId, required, reserved });
      available.set(ingredientId, roundAmount(left - reserved));
    }
  }

  return allocations;
}
