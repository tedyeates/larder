import { and, asc, desc, eq, isNotNull } from "drizzle-orm";
import { getDb } from "@/db";
import { categories, ingredients, stockEntries } from "@/db/schema";
import type { UnitCode } from "@/domain/units";

export interface IngredientOption {
  readonly id: string;
  readonly name: string;
  readonly stockUnit: UnitCode;
  readonly category: string;
  readonly categoryId: string;
  readonly aliases: readonly string[];
  /** Gram weights for units a recipe might use, e.g. `{ cup: 120 }`. */
  readonly gramsPer?: Partial<Record<UnitCode, number>>;
  /** The pack normally bought, e.g. 500 for a 500 g bag. */
  readonly defaultBuySize: number | null;
  /** Unit for defaultBuySize; null means the stock unit. */
  readonly defaultBuyUnit: string | null;
  /** The amount actually bought last time, as entered on the shop list. */
  readonly lastBuySize: number | null;
  /** Unit for lastBuySize; null when there is no purchase history. */
  readonly lastBuyUnit: string | null;
}

export async function listIngredientOptions(userId: string): Promise<IngredientOption[]> {
  const db = getDb();
  const [rows, purchases] = await Promise.all([
    db
      .select({
        id: ingredients.id,
        name: ingredients.name,
        stockUnit: ingredients.stockUnit,
        category: categories.name,
        categoryId: ingredients.categoryId,
        aliases: ingredients.aliases,
        gramsPer: ingredients.gramsPer,
        defaultBuySize: ingredients.defaultBuySize,
        defaultBuyUnit: ingredients.defaultBuyUnit,
      })
      .from(ingredients)
      .innerJoin(categories, eq(ingredients.categoryId, categories.id))
      .where(eq(ingredients.userId, userId))
      .orderBy(asc(categories.sortOrder), asc(ingredients.name)),
    db
      .select({
        ingredientId: stockEntries.ingredientId,
        quantity: stockEntries.quantityAsEntered,
        unit: stockEntries.unitAsEntered,
      })
      .from(stockEntries)
      .where(
        and(
          eq(stockEntries.userId, userId),
          eq(stockEntries.reason, "purchase"),
          // Only real shop ticks count. A pantry top-up via the stepper is not
          // "what I bought last time".
          isNotNull(stockEntries.shoppingItemId),
        ),
      )
      .orderBy(desc(stockEntries.createdAt)),
  ]);

  // First row per ingredient is the latest purchase; that is the amount the
  // next shop should start with.
  const lastBuy = new Map<string, { quantity: number | null; unit: string | null }>();
  for (const purchase of purchases) {
    if (!lastBuy.has(purchase.ingredientId)) {
      lastBuy.set(purchase.ingredientId, {
        quantity: purchase.quantity,
        unit: purchase.unit,
      });
    }
  }

  return rows.map((row) => {
    const previous = lastBuy.get(row.id);
    return {
      ...row,
      stockUnit: row.stockUnit as UnitCode,
      aliases: row.aliases ?? [],
      gramsPer: row.gramsPer ?? undefined,
      defaultBuySize: row.defaultBuySize ?? null,
      defaultBuyUnit: row.defaultBuyUnit ?? null,
      lastBuySize: previous?.quantity ?? null,
      lastBuyUnit: previous?.unit ?? null,
    };
  });
}
