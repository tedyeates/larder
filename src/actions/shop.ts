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
import { isIsoDate, todayIso } from "@/domain/dates";
import { balance } from "@/domain/ledger";
import { packNote, roundUpToPacks } from "@/domain/packs";
import { diffAgainstPantry, planRequirements, type Shortfall } from "@/domain/plan";
import { assertUnitCode, baseUnitFor, isUnitCode, toBase, type UnitCode } from "@/domain/units";
import { auth } from "@/lib/auth/server";
import { completeShoppingItem, getOpenList } from "@/lib/shop";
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

interface BuyableIngredient {
  readonly id: string;
  readonly name: string;
  readonly stockUnit: UnitCode;
  readonly gramsPer?: Partial<Record<UnitCode, number>>;
  readonly defaultBuySize: number | null;
  readonly defaultBuyUnit: string | null;
}

/**
 * The default pack converted into the ingredient's stock unit, with the size as
 * typed for the note. Null when there is no usable buy size: the shortfall then
 * stays exact rather than guessing a pack.
 */
function buyPackFor(
  item: BuyableIngredient,
): { readonly baseSize: number; readonly size: number; readonly unit: string } | null {
  if (item.defaultBuySize === null || item.defaultBuySize <= 0) return null;
  const unit = item.defaultBuyUnit ?? item.stockUnit;
  if (!isUnitCode(unit)) return null;
  try {
    const baseSize = toBase(item.defaultBuySize, unit, {
      id: item.id,
      name: item.name,
      stockUnit: item.stockUnit,
      gramsPer: item.gramsPer,
    });
    if (!(baseSize > 0)) return null;
    return { baseSize, size: item.defaultBuySize, unit };
  } catch {
    return null;
  }
}

/**
 * Write shortfalls into the open list, rounding to the pack size you actually
 * buy. Shared by the weekly plan generator and the single-recipe button.
 */
async function writeShortfalls(
  listId: string,
  shortfalls: readonly Shortfall[],
  ingredientMap: ReadonlyMap<string, BuyableIngredient>,
): Promise<{ written: number; kept: number }> {
  const db = getDb();
  let written = 0;
  let kept = 0;

  for (const shortfall of shortfalls) {
    const item = ingredientMap.get(shortfall.ingredientId);
    if (!item) continue;

    // Buy a whole pack, not 437 g of a 500 g bag.
    const pack = buyPackFor(item);
    const packs = pack === null ? 0 : roundUpToPacks(shortfall.shortfall, pack.baseSize);
    const quantity =
      pack === null
        ? shortfall.shortfall
        : Math.round(packs * pack.baseSize * 1_000_000) / 1_000_000;
    const note = pack === null ? null : packNote(packs, pack);

    const [existing] = await db
      .select({
        id: shoppingItems.id,
        status: shoppingItems.status,
        quantityLocked: shoppingItems.quantityLocked,
      })
      .from(shoppingItems)
      .where(
        and(
          eq(shoppingItems.listId, listId),
          eq(shoppingItems.ingredientId, item.id),
          eq(shoppingItems.origin, "generated"),
        ),
      )
      .limit(1);

    if (existing && existing.status === "pending") {
      // A quantity the human adjusted (a whole pack, say) wins over our sum.
      if (existing.quantityLocked) {
        kept += 1;
        continue;
      }
      await db
        .update(shoppingItems)
        .set({ quantity, unit: baseUnitFor(item.stockUnit), note })
        .where(eq(shoppingItems.id, existing.id));
      written += 1;
      continue;
    }
    if (existing) continue; // bought or removed already: leave it alone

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

const scheduleInput = z.object({
  buyOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
});

/**
 * Move an item between the active list and Scheduled. Scheduling keeps it out
 * of TickTick until the day arrives, because a task for next Saturday is noise
 * in today's shop.
 */
export async function scheduleShoppingItem(itemId: string, raw: unknown): Promise<ShopResult> {
  const parsed = scheduleInput.safeParse(raw);
  if (!parsed.success) return { error: "Pick a valid date." };
  if (parsed.data.buyOn !== null && !isIsoDate(parsed.data.buyOn)) {
    return { error: "Pick a valid date." };
  }

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const row = await shoppingItemForUser(itemId, user.id);
  if (!row) return { error: "That item is gone." };
  if (row.status !== "pending") return { error: "Only unbought items can be scheduled." };

  await getDb()
    .update(shoppingItems)
    .set({ buyOn: parsed.data.buyOn })
    .where(eq(shoppingItems.id, row.id));

  revalidatePath("/shop");

  if (parsed.data.buyOn !== null && parsed.data.buyOn > todayIso()) {
    // Best effort: don't leave a TickTick task for a future shop.
    try {
      await deleteTickTickTaskForItem(user.id, itemId);
    } catch {
      // The sync skips scheduled rows; a stray task is caught next time.
    }
    return { message: `${row.label} scheduled for ${parsed.data.buyOn}.` };
  }

  return { message: `${row.label} moved to the active list.` };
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

const manualInput = z.object({
  label: z.string().trim().min(1).max(80),
  ingredientId: z.uuid().optional(),
  quantity: z.coerce.number().positive().max(1_000_000).optional(),
  unit: z.string().min(1).max(16).optional(),
  /** Optional day to buy it; future dates wait in Scheduled. */
  buyOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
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
    buyOn: parsed.data.buyOn ?? null,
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
