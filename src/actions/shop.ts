"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import {
  ingredients,
  mealPlanEntries,
  mealPlans,
  planSubstitutions,
  recipeIngredients,
  recipes,
  shoppingItems,
  shoppingLists,
  stockEntries,
} from "@/db/schema";
import { balance } from "@/domain/ledger";
import { buyPackFor, type PackIngredient, packNote, roundUpToPacks } from "@/domain/packs";
import { diffAgainstPantry, planRequirements, type Shortfall } from "@/domain/plan";
import { assertUnitCode, baseUnitFor, isUnitCode, toBase, type UnitCode } from "@/domain/units";
import { auth } from "@/lib/auth/server";
import { rebalanceReservations, reservedByIngredient } from "@/lib/reservations";
import { completeShoppingItem, getOpenList, undoCompleteShoppingItem } from "@/lib/shop";
import { completeTickTickTaskForItem, deleteTickTickTaskForItem } from "@/lib/ticktick";
import { getOrCreateAppUser } from "@/lib/users";

async function context() {
  const { data: session } = await auth.getSession();
  if (!session?.user) return null;
  return getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
}

export interface ShopResult {
  readonly error?: string;
  readonly message?: string;
}

const weekInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * Write shortfalls into the open list, rounding to the pack size you actually
 * buy. Shared by the weekly plan generator and the single-recipe button.
 */
async function writeShortfalls(
  listId: string,
  shortfalls: readonly Shortfall[],
  ingredientMap: ReadonlyMap<string, PackIngredient>,
): Promise<{ written: number; kept: number }> {
  const db = getDb();
  let written = 0;
  let kept = 0;

  // The open list is part of the coverage. Only pending rows count: a ticked
  // row has already become pantry stock, and a removed row is not on the list.
  const pending = await db
    .select({
      id: shoppingItems.id,
      ingredientId: shoppingItems.ingredientId,
      quantity: shoppingItems.quantity,
      unit: shoppingItems.unit,
      quantityLocked: shoppingItems.quantityLocked,
      origin: shoppingItems.origin,
    })
    .from(shoppingItems)
    .where(and(eq(shoppingItems.listId, listId), eq(shoppingItems.status, "pending")));

  type PendingRow = (typeof pending)[number] & { baseQuantity: number };
  const byIngredient = new Map<string, PendingRow[]>();
  for (const row of pending) {
    if (row.ingredientId === null || row.quantity === null || row.unit === null) continue;
    const item = ingredientMap.get(row.ingredientId);
    if (!item || !isUnitCode(row.unit)) continue;

    let baseQuantity: number;
    try {
      baseQuantity = toBase(row.quantity, row.unit, item);
    } catch {
      continue;
    }

    const rows = byIngredient.get(row.ingredientId) ?? [];
    rows.push({ ...row, baseQuantity });
    byIngredient.set(row.ingredientId, rows);
  }

  for (const shortfall of shortfalls) {
    const item = ingredientMap.get(shortfall.ingredientId);
    if (!item) continue;

    const listed = byIngredient.get(item.id) ?? [];
    const listedAmount = listed.reduce((total, row) => total + row.baseQuantity, 0);
    const stillNeeded = shortfall.shortfall - listedAmount;

    if (listed.some((row) => row.origin === "generated" && row.quantityLocked)) {
      // A quantity the human adjusted (a whole pack, say) wins over our sum.
      kept += 1;
    }

    const generated = listed.filter((row) => row.origin === "generated" && !row.quantityLocked);
    const generatedAmount = generated.reduce((total, row) => total + row.baseQuantity, 0);
    const otherListedAmount = listedAmount - generatedAmount;
    const [keep, ...extras] = generated;

    const removeExtras = async () => {
      if (extras.length === 0) return;
      await db
        .update(shoppingItems)
        .set({ status: "removed" })
        .where(
          inArray(
            shoppingItems.id,
            extras.map((row) => row.id),
          ),
        );
    };

    // Older generators could leave several pending rows for one ingredient.
    // If the list already covers the need, fold them together without buying
    // more.
    if (stillNeeded <= 0) {
      if (keep !== undefined && extras.length > 0) {
        await db
          .update(shoppingItems)
          .set({ quantity: generatedAmount, unit: baseUnitFor(item.stockUnit), note: null })
          .where(eq(shoppingItems.id, keep.id));
        await removeExtras();
      }
      continue;
    }

    const target = shortfall.shortfall - otherListedAmount;

    // Buy a whole pack, not 437 g of a 500 g bag.
    const pack = buyPackFor(item);
    const packs = pack === null ? 0 : roundUpToPacks(target, pack.baseSize);
    const quantity =
      pack === null ? target : Math.round(packs * pack.baseSize * 1_000_000) / 1_000_000;
    const note = pack === null ? null : packNote(packs, pack);

    if (keep !== undefined) {
      await db
        .update(shoppingItems)
        .set({ quantity, unit: baseUnitFor(item.stockUnit), note })
        .where(eq(shoppingItems.id, keep.id));
      await removeExtras();
      written += 1;
      continue;
    }

    await db.insert(shoppingItems).values({
      listId,
      ingredientId: item.id,
      label: item.name,
      quantity,
      unit: baseUnitFor(item.stockUnit),
      note,
      origin: "generated",
      status: "pending",
    });
    written += 1;
  }

  return { written, kept };
}

export async function generateShoppingList(week: unknown): Promise<ShopResult> {
  const parsed = weekInput.safeParse(week);
  if (!parsed.success) return { error: "That week doesn't look right." };

  const user = await context();
  if (!user) return { error: "You are signed out." };
  const db = getDb();

  // Make the week's reservations reflect the current pantry before diffing.
  await rebalanceReservations(user.id);

  const planned = await db
    .select({
      id: mealPlanEntries.id,
      recipeId: mealPlanEntries.recipeId,
      portions: mealPlanEntries.portions,
    })
    .from(mealPlanEntries)
    .innerJoin(mealPlans, eq(mealPlanEntries.planId, mealPlans.id))
    .where(
      and(
        eq(mealPlans.userId, user.id),
        eq(mealPlans.weekStart, parsed.data),
        eq(mealPlanEntries.kind, "recipe"),
        eq(mealPlanEntries.status, "planned"),
      ),
    );

  const swaps =
    planned.length === 0
      ? []
      : await db
          .select({
            entryId: planSubstitutions.planEntryId,
            ingredientId: planSubstitutions.ingredientId,
            substituteId: planSubstitutions.substituteId,
          })
          .from(planSubstitutions)
          .where(
            inArray(
              planSubstitutions.planEntryId,
              planned.map((row) => row.id),
            ),
          );

  const swapsByEntry = new Map<string, Map<string, string>>();
  for (const swap of swaps) {
    const map = swapsByEntry.get(swap.entryId) ?? new Map<string, string>();
    map.set(swap.ingredientId, swap.substituteId);
    swapsByEntry.set(swap.entryId, map);
  }

  const meals = planned.flatMap((row) =>
    row.recipeId === null
      ? []
      : [
          {
            recipeId: row.recipeId,
            portions: row.portions,
            substitutions: swapsByEntry.get(row.id) ?? new Map<string, string>(),
          },
        ],
  );
  if (meals.length === 0) return { message: "Nothing planned that week. Add a meal first." };

  const recipeIds = [...new Set(meals.map((meal) => meal.recipeId))];
  const [recipeRows, lineRows, catalogue, lots] = await Promise.all([
    db
      .select()
      .from(recipes)
      .where(and(eq(recipes.userId, user.id))),
    db.select().from(recipeIngredients),
    db.select().from(ingredients).where(eq(ingredients.userId, user.id)),
    db.select().from(stockEntries).where(eq(stockEntries.userId, user.id)),
  ]);

  const ingredientMap = new Map(
    catalogue.map((item) => [
      item.id,
      {
        id: item.id,
        name: item.name,
        stockUnit: item.stockUnit as UnitCode,
        gramsPer: item.gramsPer ?? undefined,
        defaultBuySize: item.defaultBuySize,
        defaultBuyUnit: item.defaultBuyUnit,
      },
    ]),
  );

  const recipeMap = new Map(
    recipeRows
      .filter((recipe) => recipeIds.includes(recipe.id))
      .map((recipe) => [
        recipe.id,
        {
          servings: recipe.servings,
          lines: lineRows
            .filter((line) => line.recipeId === recipe.id)
            .map((line) => ({
              ingredientId: line.ingredientId,
              quantity: line.quantity,
              unit: line.unit !== null && isUnitCode(line.unit) ? line.unit : null,
              optional: line.isOptional,
              label: line.rawText,
            })),
        },
      ]),
  );

  const { requirements } = planRequirements(meals, recipeMap, ingredientMap);

  const balances = new Map<string, number>();
  for (const item of ingredientMap.keys()) {
    balances.set(
      item,
      balance(
        lots
          .filter((lot) => lot.ingredientId === item)
          .map((lot) => ({
            id: lot.id,
            ingredientId: lot.ingredientId,
            quantity: lot.quantity,
            acquiredAt: lot.acquiredAt,
            bestBefore: lot.bestBefore,
            reason: lot.reason,
          })),
      ),
    );
  }

  // Other weeks' meals have first claim on the stock. This week's own
  // reservations are the demand being priced, so they are not subtracted.
  const reservedElsewhere = await reservedByIngredient(
    user.id,
    planned.map((row) => row.id),
  );
  for (const [ingredientId, reserved] of reservedElsewhere) {
    balances.set(ingredientId, Math.max(0, (balances.get(ingredientId) ?? 0) - reserved));
  }

  const shortfalls = diffAgainstPantry(requirements, balances);
  if (shortfalls.length === 0) return { message: "The pantry already covers that week." };

  const list = await getOpenList(user.id);
  const { written, kept } = await writeShortfalls(list.id, shortfalls, ingredientMap);

  revalidatePath("/shop");
  const keptNote = kept === 0 ? "" : ` ${kept} edited amount(s) left as they were.`;
  return { message: `${written} item(s) added to the list.${keptNote}` };
}

const recipeShopInput = z.object({
  recipeId: z.uuid(),
  portions: z.coerce.number().int().min(1).max(48),
});

/**
 * Add one recipe's missing ingredients to the open shopping list, scaled to
 * the portions on screen and diffed against the pantry. Same pack rounding as
 * the weekly plan so the two paths cannot disagree.
 */
export async function addRecipeToShoppingList(raw: unknown): Promise<ShopResult> {
  const parsed = recipeShopInput.safeParse(raw);
  if (!parsed.success) return { error: "Pick a recipe and a portion count." };

  const user = await context();
  if (!user) return { error: "You are signed out." };
  const db = getDb();

  await rebalanceReservations(user.id);

  const [recipe] = await db
    .select()
    .from(recipes)
    .where(and(eq(recipes.id, parsed.data.recipeId), eq(recipes.userId, user.id)))
    .limit(1);
  if (!recipe) return { error: "That recipe is gone." };

  const [lineRows, catalogue, lots] = await Promise.all([
    db
      .select({
        ingredientId: recipeIngredients.ingredientId,
        quantity: recipeIngredients.quantity,
        unit: recipeIngredients.unit,
        optional: recipeIngredients.isOptional,
        label: recipeIngredients.rawText,
      })
      .from(recipeIngredients)
      .where(eq(recipeIngredients.recipeId, recipe.id))
      .orderBy(recipeIngredients.sortOrder),
    db.select().from(ingredients).where(eq(ingredients.userId, user.id)),
    db.select().from(stockEntries).where(eq(stockEntries.userId, user.id)),
  ]);

  const ingredientMap = new Map(
    catalogue.map((item) => [
      item.id,
      {
        id: item.id,
        name: item.name,
        stockUnit: item.stockUnit as UnitCode,
        gramsPer: item.gramsPer ?? undefined,
        defaultBuySize: item.defaultBuySize,
        defaultBuyUnit: item.defaultBuyUnit,
      },
    ]),
  );

  const recipeMap = new Map([
    [
      recipe.id,
      {
        servings: recipe.servings,
        lines: lineRows.map((line) => ({
          ingredientId: line.ingredientId,
          quantity: line.quantity,
          unit: line.unit !== null && isUnitCode(line.unit) ? line.unit : null,
          optional: line.optional,
          label: line.label,
        })),
      },
    ],
  ]);

  const { requirements } = planRequirements(
    [{ recipeId: recipe.id, portions: parsed.data.portions, substitutions: new Map() }],
    recipeMap,
    ingredientMap,
  );

  if (requirements.length === 0) {
    return { error: "No ingredients in this recipe are matched to your catalogue yet." };
  }

  const balances = new Map<string, number>();
  for (const ingredientId of ingredientMap.keys()) {
    balances.set(
      ingredientId,
      balance(
        lots
          .filter((lot) => lot.ingredientId === ingredientId)
          .map((lot) => ({
            id: lot.id,
            ingredientId: lot.ingredientId,
            quantity: lot.quantity,
            acquiredAt: lot.acquiredAt,
            bestBefore: lot.bestBefore,
            reason: lot.reason,
          })),
      ),
    );
  }

  // Meal reservations have first claim: a standalone recipe should top up the
  // list for anything the pantry cannot cover after those claims.
  const reserved = await reservedByIngredient(user.id);
  for (const [ingredientId, quantity] of reserved) {
    balances.set(ingredientId, Math.max(0, (balances.get(ingredientId) ?? 0) - quantity));
  }

  const shortfalls = diffAgainstPantry(requirements, balances);
  if (shortfalls.length === 0) {
    return { message: "The pantry already covers this recipe." };
  }

  const list = await getOpenList(user.id);
  const { written, kept } = await writeShortfalls(list.id, shortfalls, ingredientMap);
  revalidatePath("/shop");

  const keptNote = kept === 0 ? "" : ` ${kept} edited amount(s) left as they were.`;
  if (written === 0) {
    return { message: `Nothing added; the list is already up to date.${keptNote}` };
  }
  return { message: `${written} item(s) added from ${recipe.title}.${keptNote}` };
}

async function shoppingItemForUser(itemId: string, userId: string) {
  const [row] = await getDb()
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
  return row ?? null;
}

const quantityInput = z.object({
  quantity: z.coerce.number().positive().max(1_000_000),
  unit: z.string().min(1).max(16),
});

/**
 * Change the amount on an unbought item. It touches the list only — no stock
 * moves until the item is ticked. The new amount is locked so "Refresh list"
 * leaves it alone: you buy the pack, not our arithmetic.
 */
export async function updateShoppingItem(itemId: string, input: unknown): Promise<ShopResult> {
  const parsed = quantityInput.safeParse(input);
  if (!parsed.success) return { error: "Give the item an amount above zero." };

  const user = await context();
  if (!user) return { error: "You are signed out." };
  const db = getDb();

  const row = await shoppingItemForUser(itemId, user.id);
  if (!row) return { error: "That item is gone." };
  if (row.status !== "pending") return { error: "Only unbought items can be edited." };

  let unit: UnitCode;
  try {
    unit = assertUnitCode(parsed.data.unit);
  } catch {
    return { error: `Unknown unit: ${parsed.data.unit}` };
  }

  if (row.ingredientId !== null) {
    const [item] = await db
      .select()
      .from(ingredients)
      .where(and(eq(ingredients.id, row.ingredientId), eq(ingredients.userId, user.id)))
      .limit(1);
    if (!item) return { error: "That ingredient is gone." };

    try {
      toBase(parsed.data.quantity, unit, {
        id: item.id,
        name: item.name,
        stockUnit: item.stockUnit as UnitCode,
        gramsPer: item.gramsPer ?? undefined,
      });
    } catch {
      return {
        error: `${row.label}: ${unit} can't be converted to ${item.stockUnit}. Pick a unit that fits.`,
      };
    }
  }

  await db
    .update(shoppingItems)
    .set({ quantity: parsed.data.quantity, unit, quantityLocked: true, note: null })
    .where(eq(shoppingItems.id, row.id));

  revalidatePath("/shop");
  return { message: `${row.label} set to ${parsed.data.quantity} ${unit}.` };
}

export async function tickShoppingItem(itemId: string): Promise<ShopResult> {
  const user = await context();
  if (!user) return { error: "You are signed out." };

  const result = await completeShoppingItem(user.id, itemId);
  if (result.error) return result;

  revalidatePath("/shop");
  revalidatePath("/pantry");
  // Best effort: if this item came from TickTick, tick it there too.
  try {
    await completeTickTickTaskForItem(user.id, itemId);
  } catch {
    // Local pantry is already updated; the next sync can reconcile TickTick.
  }
  return result;
}

/** Put a ticked item back on the list and reverse its pantry purchase. */
export async function untickShoppingItem(itemId: string): Promise<ShopResult> {
  const user = await context();
  if (!user) return { error: "You are signed out." };

  const result = await undoCompleteShoppingItem(user.id, itemId);
  if (result.error) return result;

  revalidatePath("/shop");
  revalidatePath("/pantry");
  return result;
}

const manualInput = z.object({
  label: z.string().trim().min(1).max(80),
  ingredientId: z.uuid().optional(),
  quantity: z.coerce.number().positive().max(1_000_000).optional(),
  unit: z.string().min(1).max(16).optional(),
});

export async function addManualItem(input: unknown): Promise<ShopResult> {
  const parsed = manualInput.safeParse(input);
  if (!parsed.success) return { error: "Give the item a name." };

  const user = await context();
  if (!user) return { error: "You are signed out." };
  const db = getDb();
  const list = await getOpenList(user.id);

  let unit = parsed.data.unit;
  if (!unit && parsed.data.ingredientId) {
    const [item] = await db
      .select()
      .from(ingredients)
      .where(eq(ingredients.id, parsed.data.ingredientId))
      .limit(1);
    if (item) unit = baseUnitFor(item.stockUnit as UnitCode);
  }

  await db.insert(shoppingItems).values({
    listId: list.id,
    ingredientId: parsed.data.ingredientId ?? null,
    label: parsed.data.label,
    quantity: parsed.data.quantity ?? null,
    unit: unit ?? null,
    origin: "manual",
    status: "pending",
  });

  revalidatePath("/shop");
  return { message: `${parsed.data.label} added.` };
}

export async function removeShoppingItem(itemId: string): Promise<ShopResult> {
  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [row] = await db
    .select({ id: shoppingItems.id })
    .from(shoppingItems)
    .innerJoin(shoppingLists, eq(shoppingItems.listId, shoppingLists.id))
    .where(and(eq(shoppingItems.id, itemId), eq(shoppingLists.userId, user.id)))
    .limit(1);
  if (!row) return { error: "That item is gone." };

  await db.update(shoppingItems).set({ status: "removed" }).where(eq(shoppingItems.id, row.id));
  revalidatePath("/shop");
  // Best effort: keep TickTick from showing a task that no longer exists here.
  try {
    await deleteTickTickTaskForItem(user.id, itemId);
  } catch {
    // The local list is already correct; the next sync can clean up TickTick.
  }
  return { message: "Removed." };
}
