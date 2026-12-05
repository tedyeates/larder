import { and, eq } from "drizzle-orm";
import { convertBetweenIngredients, isUnitCode, toBase, type UnitCode } from "../domain/units";
import { getDb } from "./index";
import {
  ingredients,
  recipeIngredients,
  recipes,
  shoppingItems,
  shoppingLists,
  stockEntries,
  users,
} from "./schema";

/**
 * One-off catalogue cleanup: fold a duplicate ingredient into its canonical
 * row. The app's ingredient sheet exposes the same operation; this script exists
 * for seeded duplicates and scripted fixes.
 *
 *   tsx --env-file=.env.local src/db/merge-ingredient.ts crushed-tomatoes chopped-tomatoes
 */

async function main() {
  const [sourceSlug, targetSlug] = process.argv.slice(2);
  if (!sourceSlug || !targetSlug || sourceSlug === targetSlug) {
    console.error("Usage: merge-ingredient.ts <source-slug> <target-slug>");
    process.exitCode = 1;
    return;
  }

  const db = getDb();
  const [user] = await db.select({ id: users.id }).from(users).limit(1);
  if (!user) {
    console.error("No user rows; nothing to scope the catalogue to.");
    process.exitCode = 1;
    return;
  }

  const catalogue = await db.select().from(ingredients).where(eq(ingredients.userId, user.id));
  const source = catalogue.find((item) => item.slug === sourceSlug);
  const target = catalogue.find((item) => item.slug === targetSlug);
  if (!source || !target) {
    console.error(`Could not find both ingredients (${sourceSlug} → ${targetSlug}).`);
    process.exitCode = 1;
    return;
  }

  const from = {
    id: source.id,
    name: source.name,
    stockUnit: source.stockUnit as UnitCode,
    gramsPer: source.gramsPer ?? undefined,
  };
  const to = {
    id: target.id,
    name: target.name,
    stockUnit: target.stockUnit as UnitCode,
    gramsPer: target.gramsPer ?? undefined,
  };

  const lots = await db
    .select({ id: stockEntries.id, quantity: stockEntries.quantity })
    .from(stockEntries)
    .where(eq(stockEntries.ingredientId, source.id));

  let conversions: { id: string; quantity: number }[] = [];
  if (source.stockUnit !== target.stockUnit) {
    try {
      conversions = lots.map((lot) => ({
        id: lot.id,
        quantity: convertBetweenIngredients(lot.quantity, from, to),
      }));
    } catch {
      console.error(
        `Cannot convert ${source.stockUnit} to ${target.stockUnit} without a weight. Add it first.`,
      );
      process.exitCode = 1;
      return;
    }
  }

  const lines = await db
    .select({
      id: recipeIngredients.id,
      quantity: recipeIngredients.quantity,
      unit: recipeIngredients.unit,
    })
    .from(recipeIngredients)
    .innerJoin(recipes, eq(recipeIngredients.recipeId, recipes.id))
    .where(and(eq(recipeIngredients.ingredientId, source.id), eq(recipes.userId, user.id)));

  for (const line of lines) {
    if (line.quantity === null || line.unit === null || !isUnitCode(line.unit)) continue;
    try {
      toBase(line.quantity, line.unit, to);
    } catch {
      console.error(`Recipe line ${line.id} cannot convert ${line.unit} to ${target.stockUnit}.`);
      process.exitCode = 1;
      return;
    }
  }

  const items = await db
    .select({ id: shoppingItems.id })
    .from(shoppingItems)
    .innerJoin(shoppingLists, eq(shoppingItems.listId, shoppingLists.id))
    .where(and(eq(shoppingItems.ingredientId, source.id), eq(shoppingLists.userId, user.id)));

  const aliasKeys = new Set<string>();
  const aliases = [...(target.aliases ?? []), source.name, ...(source.aliases ?? [])].filter(
    (alias) => {
      const key = alias.toLowerCase();
      if (key === target.name.toLowerCase() || aliasKeys.has(key)) return false;
      aliasKeys.add(key);
      return true;
    },
  );

  const mergedGrams = {
    ...(source.gramsPer ?? {}),
    ...(target.gramsPer ?? {}),
  };

  await db.transaction(async (tx) => {
    if (conversions.length > 0) {
      for (const row of conversions) {
        await tx
          .update(stockEntries)
          .set({
            ingredientId: target.id,
            quantity: row.quantity,
            unitAsEntered: null,
            quantityAsEntered: null,
          })
          .where(eq(stockEntries.id, row.id));
      }
    } else {
      await tx
        .update(stockEntries)
        .set({ ingredientId: target.id })
        .where(eq(stockEntries.ingredientId, source.id));
    }

    await tx
      .update(recipeIngredients)
      .set({ ingredientId: target.id })
      .where(eq(recipeIngredients.ingredientId, source.id));

    await tx
      .update(shoppingItems)
      .set({ ingredientId: target.id })
      .where(eq(shoppingItems.ingredientId, source.id));

    await tx
      .update(ingredients)
      .set({
        aliases,
        gramsPer: Object.keys(mergedGrams).length > 0 ? mergedGrams : null,
        shelfLifeDays: target.shelfLifeDays ?? source.shelfLifeDays,
        defaultBuySize: target.defaultBuySize ?? source.defaultBuySize,
        defaultBuyUnit: target.defaultBuyUnit ?? source.defaultBuyUnit,
      })
      .where(eq(ingredients.id, target.id));

    await tx.delete(ingredients).where(eq(ingredients.id, source.id));
  });

  console.log(
    `Merged ${source.name} (${sourceSlug}) into ${target.name} (${targetSlug}): ` +
      `${lots.length} stock row(s), ${lines.length} recipe line(s), ${items.length} shopping item(s).`,
  );
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
