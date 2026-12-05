/**
 * Shops sell packs, not arithmetic. A generated shortfall is rounded up to whole
 * packs when the ingredient has a default buy size, so the list tells you what
 * to put in the trolley and the tick adds exactly that much to the pantry.
 */

export interface BuySize {
  readonly size: number;
  readonly unit: string;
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
