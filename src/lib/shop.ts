import { and, asc, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { getDb } from "@/db";
import {
  aisles,
  ingredients,
  mealPlanEntries,
  mealPlans,
  planSubstitutions,
  recipeIngredients,
  recipes,
  shoppingItems,
  shoppingLists,
  shops,
  stockEntries,
} from "@/db/schema";
import { addDays, todayIso } from "@/domain/dates";
import { type RecipeLine, scaleRecipe } from "@/domain/plan";
import type { Slot } from "@/domain/slots";
import { assertUnitCode, formatQuantity, isUnitCode, toBase, type UnitCode } from "@/domain/units";

export interface ShoppingRow {
  readonly id: string;
  readonly label: string;
  readonly quantity: number | null;
  readonly unit: string | null;
  readonly display: string;
  readonly status: "pending" | "ticked" | "removed";
  readonly origin: "generated" | "manual";
  readonly ingredientId: string | null;
  readonly quantityLocked: boolean;
  /** Pack hint, e.g. "2 × 500 g". */
  readonly note: string | null;
  readonly ticktickTaskId: string | null;
  readonly ticktickProjectId: string | null;
  readonly ticktickTitle: string | null;
  readonly shopId: string | null;
  readonly shopName: string | null;
  readonly shopSortOrder: number | null;
  readonly aisleId: string | null;
  readonly aisleName: string | null;
  readonly aisleSortOrder: number | null;
}

export async function getOpenList(userId: string): Promise<{ id: string; name: string }> {
  const db = getDb();
  const [existing] = await db
    .select({ id: shoppingLists.id, name: shoppingLists.name })
    .from(shoppingLists)
    .where(and(eq(shoppingLists.userId, userId), eq(shoppingLists.status, "open")))
    .limit(1);
  if (existing) return existing;

  const [created] = await db
    .insert(shoppingLists)
    .values({ userId, name: "Shopping" })
    .returning({ id: shoppingLists.id, name: shoppingLists.name });
  if (!created) throw new Error("Could not open a shopping list");
  return created;
}

export async function getShoppingRows(listId: string): Promise<ShoppingRow[]> {
  const rows = await getDb()
    .select({
      id: shoppingItems.id,
      label: shoppingItems.label,
      quantity: shoppingItems.quantity,
      unit: shoppingItems.unit,
      status: shoppingItems.status,
      origin: shoppingItems.origin,
      ingredientId: shoppingItems.ingredientId,
      quantityLocked: shoppingItems.quantityLocked,
      note: shoppingItems.note,
      tickedAt: shoppingItems.tickedAt,
      ticktickTaskId: shoppingItems.ticktickTaskId,
      ticktickProjectId: shoppingItems.ticktickProjectId,
      ticktickTitle: shoppingItems.ticktickTitle,
      shopId: shops.id,
      shopName: shops.name,
      shopSortOrder: shops.sortOrder,
      aisleId: aisles.id,
      aisleName: aisles.name,
      aisleSortOrder: aisles.sortOrder,
    })
    .from(shoppingItems)
    .leftJoin(ingredients, eq(shoppingItems.ingredientId, ingredients.id))
    .leftJoin(shops, eq(ingredients.shopId, shops.id))
    .leftJoin(aisles, eq(ingredients.aisleId, aisles.id))
    .where(eq(shoppingItems.listId, listId))
    .orderBy(asc(shoppingItems.sortOrder), asc(shoppingItems.label));

  // Bought items leave the screen after a week, but the row stays for history.
  const boughtCutoff = Date.now() - 7 * 86_400_000;

  return rows
    .filter((row) => {
      if (row.status === "removed") return false;
      if (row.status !== "ticked") return true;
      return row.tickedAt === null || row.tickedAt.getTime() >= boughtCutoff;
    })
    .map((row) => {
      const quantity = row.quantity ?? null;
      const unit = row.unit ?? null;
      return {
        id: row.id,
        label: row.label,
        quantity,
        unit,
        display:
          quantity === null ? "" : `${Math.round(quantity * 1000) / 1000} ${unit ?? ""}`.trim(),
        status: row.status,
        origin: row.origin,
        ingredientId: row.ingredientId,
        quantityLocked: row.quantityLocked,
        note: row.note,
        ticktickTaskId: row.ticktickTaskId,
        ticktickProjectId: row.ticktickProjectId,
        ticktickTitle: row.ticktickTitle,
        shopId: row.shopId,
        shopName: row.shopName,
        shopSortOrder: row.shopSortOrder,
        aisleId: row.aisleId,
        aisleName: row.aisleName,
        aisleSortOrder: row.aisleSortOrder,
      };
    });
}

export interface ShoppingMealUse {
  readonly entryId: string;
  readonly recipeId: string;
  readonly title: string;
  readonly week: string;
  readonly day: string;
  readonly slot: Slot;
  readonly portions: number;
  readonly status: "planned" | "cooked" | "eaten" | "skipped";
  /** How much this meal needs, formatted in the ingredient's stock unit. */
  readonly amount: string;
}

export type ShoppingMealUses = Readonly<Record<string, readonly ShoppingMealUse[]>>;

/**
 * Which meals in the current/upcoming plan need each ingredient. Uses the same
 * swap-aware scaling as the shopping generator, so a swapped ingredient points
 * back at the meal that actually buys it. If there is no current/future plan
 * with entries, fall back to the most recent past plan so a carried-over list
 * still explains itself.
 */
export async function getShoppingMealUses(
  userId: string,
  currentWeek: string,
): Promise<Record<string, ShoppingMealUse[]>> {
  const db = getDb();
  const entries = await db
    .select({
      id: mealPlanEntries.id,
      recipeId: mealPlanEntries.recipeId,
      title: recipes.title,
      servings: recipes.servings,
      portions: mealPlanEntries.portions,
      day: mealPlanEntries.day,
      slot: mealPlanEntries.slot,
      status: mealPlanEntries.status,
      week: mealPlans.weekStart,
    })
    .from(mealPlanEntries)
    .innerJoin(mealPlans, eq(mealPlanEntries.planId, mealPlans.id))
    .innerJoin(recipes, eq(mealPlanEntries.recipeId, recipes.id))
    .where(
      and(
        eq(mealPlans.userId, userId),
        ne(mealPlans.status, "archived"),
        eq(mealPlanEntries.kind, "recipe"),
        isNotNull(mealPlanEntries.recipeId),
        ne(mealPlanEntries.status, "skipped"),
      ),
    )
    .orderBy(
      asc(mealPlans.weekStart),
      asc(mealPlanEntries.day),
      asc(mealPlanEntries.slot),
      asc(mealPlanEntries.sortOrder),
    );

  if (entries.length === 0) return {};

  const upcoming = entries.filter((entry) => entry.week >= currentWeek);
  const latestWeek = entries.reduce(
    (latest, entry) => (entry.week.localeCompare(latest) > 0 ? entry.week : latest),
    entries[0]?.week ?? currentWeek,
  );
  const chosen =
    upcoming.length > 0 ? upcoming : entries.filter((entry) => entry.week === latestWeek);

  const entryIds = chosen.map((entry) => entry.id);
  const recipeIds = [
    ...new Set(chosen.flatMap((entry) => (entry.recipeId ? [entry.recipeId] : []))),
  ];

  const [lineRows, catalogue, swapRows] = await Promise.all([
    db
      .select({
        recipeId: recipeIngredients.recipeId,
        ingredientId: recipeIngredients.ingredientId,
        quantity: recipeIngredients.quantity,
        unit: recipeIngredients.unit,
        optional: recipeIngredients.isOptional,
        label: recipeIngredients.rawText,
      })
      .from(recipeIngredients)
      .where(inArray(recipeIngredients.recipeId, recipeIds))
      .orderBy(asc(recipeIngredients.sortOrder)),
    db.select().from(ingredients).where(eq(ingredients.userId, userId)),
    db
      .select({
        entryId: planSubstitutions.planEntryId,
        ingredientId: planSubstitutions.ingredientId,
        substituteId: planSubstitutions.substituteId,
      })
      .from(planSubstitutions)
      .where(inArray(planSubstitutions.planEntryId, entryIds)),
  ]);

  const ingredientMap = new Map(
    catalogue.map((item) => [
      item.id,
      {
        id: item.id,
        name: item.name,
        stockUnit: item.stockUnit as UnitCode,
        gramsPer: item.gramsPer ?? undefined,
      },
    ]),
  );

  const linesByRecipe = new Map<string, RecipeLine[]>();
  for (const line of lineRows) {
    const list = linesByRecipe.get(line.recipeId) ?? [];
    list.push({
      ingredientId: line.ingredientId,
      quantity: line.quantity,
      unit: line.unit !== null && isUnitCode(line.unit) ? line.unit : null,
      optional: line.optional,
      label: line.label,
    });
    linesByRecipe.set(line.recipeId, list);
  }

  const swapsByEntry = new Map<string, Map<string, string>>();
  for (const swap of swapRows) {
    const map = swapsByEntry.get(swap.entryId) ?? new Map<string, string>();
    map.set(swap.ingredientId, swap.substituteId);
    swapsByEntry.set(swap.entryId, map);
  }

  const usesByIngredient: Record<string, ShoppingMealUse[]> = {};
  for (const entry of chosen) {
    if (entry.recipeId === null) continue;
    const scaled = scaleRecipe(
      linesByRecipe.get(entry.recipeId) ?? [],
      { portions: entry.portions, recipeServings: entry.servings },
      ingredientMap,
      swapsByEntry.get(entry.id) ?? new Map<string, string>(),
    );
    for (const requirement of scaled.requirements) {
      const ingredient = ingredientMap.get(requirement.ingredientId);
      if (!ingredient) continue;
      const list = usesByIngredient[requirement.ingredientId] ?? [];
      list.push({
        entryId: entry.id,
        recipeId: entry.recipeId,
        title: entry.title,
        week: entry.week,
        day: entry.day,
        slot: entry.slot,
        portions: entry.portions,
        status: entry.status,
        amount: formatQuantity(requirement.amount, ingredient),
      });
      usesByIngredient[requirement.ingredientId] = list;
    }
  }

  return usesByIngredient;
}

export function pendingCount(rows: readonly ShoppingRow[]): number {
  return rows.filter((row) => row.status === "pending").length;
}

export interface CompleteShoppingItemResult {
  readonly error?: string;
  readonly message?: string;
}

/**
 * Tick one shopping item and, when it is measured, put it into the pantry.
 * Shared by the Shop UI and the TickTick sync so both write the same ledger row.
 */
export async function completeShoppingItem(
  userId: string,
  itemId: string,
): Promise<CompleteShoppingItemResult> {
  const db = getDb();
  const [row] = await db
    .select({
      id: shoppingItems.id,
      ingredientId: shoppingItems.ingredientId,
      label: shoppingItems.label,
      quantity: shoppingItems.quantity,
      unit: shoppingItems.unit,
      status: shoppingItems.status,
    })
    .from(shoppingItems)
    .innerJoin(shoppingLists, eq(shoppingItems.listId, shoppingLists.id))
    .where(and(eq(shoppingItems.id, itemId), eq(shoppingLists.userId, userId)))
    .limit(1);

  if (!row) return { error: "That item is gone." };
  if (row.status !== "pending") return { message: "Already ticked." };

  const today = todayIso();

  if (
    row.ingredientId === null ||
    row.quantity === null ||
    row.unit === null ||
    !isUnitCode(row.unit)
  ) {
    await db
      .update(shoppingItems)
      .set({ status: "ticked", tickedAt: new Date() })
      .where(eq(shoppingItems.id, row.id));
    return { message: `${row.label} ticked.` };
  }

  const [item] = await db
    .select()
    .from(ingredients)
    .where(and(eq(ingredients.id, row.ingredientId), eq(ingredients.userId, userId)))
    .limit(1);
  if (!item) return { error: "That ingredient is gone." };

  let amount: number;
  try {
    amount = toBase(row.quantity, assertUnitCode(row.unit), {
      id: item.id,
      name: item.name,
      stockUnit: item.stockUnit as UnitCode,
      gramsPer: item.gramsPer ?? undefined,
    });
  } catch {
    return { error: `${row.label}: ${row.unit} can't be converted.` };
  }

  const bestBefore = item.shelfLifeDays === null ? null : addDays(today, item.shelfLifeDays);

  await db.transaction(async (tx) => {
    const [entry] = await tx
      .insert(stockEntries)
      .values({
        userId,
        ingredientId: item.id,
        quantity: amount,
        unitAsEntered: row.unit,
        quantityAsEntered: row.quantity,
        reason: "purchase",
        acquiredAt: today,
        bestBefore,
        shoppingItemId: row.id,
      })
      .returning({ id: stockEntries.id });

    await tx
      .update(shoppingItems)
      .set({ status: "ticked", tickedAt: new Date(), resultingStockEntryId: entry?.id })
      .where(eq(shoppingItems.id, row.id));

    // Remember what actually came home: next time this ingredient is planned,
    // the default pack is the amount just bought.
    await tx
      .update(ingredients)
      .set({ defaultBuySize: row.quantity, defaultBuyUnit: row.unit })
      .where(eq(ingredients.id, item.id));
  });

  return { message: `${row.label} added to the pantry.` };
}

/**
 * Undo a tick by putting the item back on the list. The purchase stock row is
 * removed when it is still safe to do so; if the pantry picked up more stock
 * than this row can give back without going negative, refuse instead of
 * corrupting the ledger. Free-text items have no stock row, so unticking just
 * moves them back. TickTick links are cleared so a later sync does not re-tick
 * the item from the old completed task.
 */
export async function undoCompleteShoppingItem(
  userId: string,
  itemId: string,
): Promise<CompleteShoppingItemResult> {
  const db = getDb();
  const [row] = await db
    .select({
      id: shoppingItems.id,
      label: shoppingItems.label,
      status: shoppingItems.status,
      resultingStockEntryId: shoppingItems.resultingStockEntryId,
    })
    .from(shoppingItems)
    .innerJoin(shoppingLists, eq(shoppingItems.listId, shoppingLists.id))
    .where(and(eq(shoppingItems.id, itemId), eq(shoppingLists.userId, userId)))
    .limit(1);

  if (!row) return { error: "That item is gone." };
  if (row.status !== "ticked") return { message: `${row.label} is already on the list.` };

  let purchaseId: string | null = null;
  if (row.resultingStockEntryId !== null) {
    const [entry] = await db
      .select({
        id: stockEntries.id,
        ingredientId: stockEntries.ingredientId,
        quantity: stockEntries.quantity,
      })
      .from(stockEntries)
      .where(
        and(
          eq(stockEntries.id, row.resultingStockEntryId),
          eq(stockEntries.userId, userId),
          eq(stockEntries.shoppingItemId, row.id),
          eq(stockEntries.reason, "purchase"),
        ),
      )
      .limit(1);

    if (entry) {
      const lots = await db
        .select({ quantity: stockEntries.quantity })
        .from(stockEntries)
        .where(eq(stockEntries.ingredientId, entry.ingredientId));
      const balance = lots.reduce((total, lot) => total + lot.quantity, 0);
      if (balance + 1e-6 < entry.quantity) {
        return {
          error: `Can't undo ${row.label}: some of it has already been used.`,
        };
      }
      purchaseId = entry.id;
    }
  }

  await db.transaction(async (tx) => {
    if (purchaseId !== null) {
      await tx.delete(stockEntries).where(eq(stockEntries.id, purchaseId));
    }
    await tx
      .update(shoppingItems)
      .set({
        status: "pending",
        tickedAt: null,
        resultingStockEntryId: null,
        ticktickTaskId: null,
        ticktickProjectId: null,
        ticktickTitle: null,
      })
      .where(eq(shoppingItems.id, row.id));
  });

  return { message: `${row.label} moved back to the list.` };
}
