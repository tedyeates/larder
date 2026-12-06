/** What the shop form should start with for an ingredient. */
export interface BuyDefaults {
  readonly lastBuySize: number | null;
  readonly lastBuyUnit: string | null;
  readonly defaultBuySize: number | null;
  readonly defaultBuyUnit: string | null;
}

export interface BuyAmount {
  readonly size: number;
  readonly unit: string | null;
}

/**
 * Last bought wins over the configured pack size: the shop form should repeat
 * what actually came home, not the theoretical pack.
 */
export function preferredBuyAmount(defaults: BuyDefaults): BuyAmount | null {
  if (defaults.lastBuySize !== null && defaults.lastBuySize > 0) {
    return { size: defaults.lastBuySize, unit: defaults.lastBuyUnit };
  }
  if (defaults.defaultBuySize !== null && defaults.defaultBuySize > 0) {
    return { size: defaults.defaultBuySize, unit: defaults.defaultBuyUnit };
  }
  return null;
}
