/**
 * Shopping list walk order. With a shop selected, aisle order is the thing that
 * matters; across all shops, shop order comes first.
 */

export interface ShopSortable {
  readonly shopSortOrder: number | null;
  readonly aisleSortOrder: number | null;
  readonly label: string;
}

export function sortShoppingList<T extends ShopSortable>(
  rows: readonly T[],
  shopId: string | null,
): T[] {
  return [...rows].sort((a, b) => {
    if (shopId === null) {
      const byShop =
        (a.shopSortOrder ?? Number.MAX_SAFE_INTEGER) - (b.shopSortOrder ?? Number.MAX_SAFE_INTEGER);
      if (byShop !== 0) return byShop;
    }

    const byAisle =
      (a.aisleSortOrder ?? Number.MAX_SAFE_INTEGER) - (b.aisleSortOrder ?? Number.MAX_SAFE_INTEGER);
    if (byAisle !== 0) return byAisle;

    return a.label.localeCompare(b.label);
  });
}
