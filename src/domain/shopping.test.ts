import { describe, expect, it } from "vitest";
import { sortShoppingList } from "./shopping";

const row = (label: string, shop: number | null, aisle: number | null) => ({
  label,
  shopSortOrder: shop,
  aisleSortOrder: aisle,
});

describe("sortShoppingList", () => {
  it("sorts a selected shop by aisle order", () => {
    const rows = [row("Frozen peas", 0, 4), row("Bananas", 0, 0), row("Bread", 0, 1)];
    expect(sortShoppingList(rows, "shop-1").map((item) => item.label)).toEqual([
      "Bananas",
      "Bread",
      "Frozen peas",
    ]);
  });

  it("keeps items with no aisle at the end", () => {
    const rows = [row("Mystery item", 0, null), row("Bread", 0, 1)];
    expect(sortShoppingList(rows, "shop-1").map((item) => item.label)).toEqual([
      "Bread",
      "Mystery item",
    ]);
  });

  it("uses shop order before aisle order in the all-shops view", () => {
    const rows = [row("Tesco bread", 1, 0), row("Lidl bread", 0, 2), row("Lidl bananas", 0, 0)];
    expect(sortShoppingList(rows, null).map((item) => item.label)).toEqual([
      "Lidl bananas",
      "Lidl bread",
      "Tesco bread",
    ]);
  });

  it("falls back to the label when both shops and aisles match", () => {
    const rows = [row("Zucchini", 0, 0), row("Apples", 0, 0)];
    expect(sortShoppingList(rows, "shop-1").map((item) => item.label)).toEqual([
      "Apples",
      "Zucchini",
    ]);
  });
});
