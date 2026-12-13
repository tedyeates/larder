/**
 * Shopping list walk order. With a shop selected, aisle order is the thing that
 * matters; across all shops, shop order comes first.
 */

export interface ShopSortable {
  readonly shopSortOrder: number | null;
  readonly aisleSortOrder: number | null;
  readonly label: string;
}

export interface AisleGroupable {
  readonly shopId: string | null;
  readonly shopName: string | null;
  readonly aisleId: string | null;
  readonly aisleName: string | null;
}

export interface AisleGroup<T> {
  readonly key: string;
  readonly label: string;
  readonly rows: T[];
}

/**
 * Split sorted rows into aisle sections. Keep the shop in the heading for the
 * all-shops view; a selected shop has only one shop, so the aisle is enough.
 */
export function groupByAisle<T extends AisleGroupable>(
  rows: readonly T[],
  includeShop: boolean,
): AisleGroup<T>[] {
  const groups = new Map<string, AisleGroup<T>>();
  for (const row of rows) {
    const key = `${row.shopId ?? "none"}:${row.aisleId ?? "none"}`;
    const aisle = row.aisleName ?? "No aisle";
    const existing = groups.get(key);
    if (existing) {
      existing.rows.push(row);
      continue;
    }

    groups.set(key, {
      key,
      label: includeShop && row.shopName !== null ? `${row.shopName} · ${aisle}` : aisle,
      rows: [row],
    });
  }
  return [...groups.values()];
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
