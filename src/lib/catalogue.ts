import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { categories, ingredients } from "@/db/schema";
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
}

export async function listIngredientOptions(userId: string): Promise<IngredientOption[]> {
  const rows = await getDb()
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
    .orderBy(asc(categories.sortOrder), asc(ingredients.name));

  return rows.map((row) => ({
    ...row,
    stockUnit: row.stockUnit as UnitCode,
    aliases: row.aliases ?? [],
    gramsPer: row.gramsPer ?? undefined,
    defaultBuySize: row.defaultBuySize ?? null,
    defaultBuyUnit: row.defaultBuyUnit ?? null,
  }));
}
