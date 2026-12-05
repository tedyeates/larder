/**
 * Shops sell packs, not arithmetic. A generated shortfall is rounded up to whole
 * packs when the ingredient has a default buy size, so the list tells you what
 * to put in the trolley and the tick adds exactly that much to the pantry.
 */

import { type IngredientUnits, isUnitCode, toBase, type UnitCode } from "./units";

export interface BuySize {
  readonly size: number;
  readonly unit: string;
}

export interface PackIngredient extends IngredientUnits {
  readonly defaultBuySize: number | null;
  readonly defaultBuyUnit: string | null;
}

export interface Pack {
  /** The pack converted into the ingredient's stock unit. */
  readonly baseSize: number;
  /** The pack as typed, for the note. */
  readonly size: number;
  readonly unit: UnitCode;
}

/**
 * The pantry's default pack, or null when none is set or its unit cannot be
 * converted. Shopping uses the base size; the note keeps the shopper's wording.
 */
export function buyPackFor(item: PackIngredient): Pack | null {
  if (item.defaultBuySize === null || item.defaultBuySize <= 0) return null;
  const unit = item.defaultBuyUnit ?? item.stockUnit;
  if (!isUnitCode(unit)) return null;
  try {
    const baseSize = toBase(item.defaultBuySize, unit, item);
    if (!(baseSize > 0)) return null;
    return { baseSize, size: item.defaultBuySize, unit };
  } catch {
    return null;
  }
}

/** How many whole packs cover `shortfall`. Zero when either number is unusable. */
export function roundUpToPacks(shortfall: number, packSize: number): number {
  if (!(shortfall > 0) || !(packSize > 0)) return 0;
  // The epsilon keeps 1.0 from rounding up to 2 after binary division.
  return Math.max(1, Math.ceil(shortfall / packSize - 1e-9));
}

/** e.g. "2 × 500 g", the note shown under a generated row. */
export function packNote(packs: number, buy: BuySize): string {
  return `${packs} × ${trimAmount(buy.size)} ${buy.unit}`;
}

function trimAmount(value: number): string {
  return String(Math.round(value * 1_000_000) / 1_000_000);
}
