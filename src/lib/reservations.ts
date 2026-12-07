import { and, asc, eq, inArray, isNotNull, ne, notInArray } from "drizzle-orm";
import { getDb } from "@/db";
import {
  ingredients,
  mealPlanEntries,
  mealPlans,
  planReservations,
  planSubstitutions,
  recipeIngredients,
  recipes,
  stockEntries,
} from "@/db/schema";
import { planRequirements } from "@/domain/plan";
import { allocateReservations, type ReservationClaim } from "@/domain/reservations";
import { isUnitCode, roundAmount, type UnitCode } from "@/domain/units";

/**
 * Recompute every planned meal's claim on the pantry, in chronological order.
 * The first meal takes what it needs; each later meal sees only what is left.
 * Rows are replaced wholesale, so this is also the backfill for plans created
 * before reservations existed.
 */
export async function rebalanceReservations(userId: string): Promise<void> {
  const db = getDb();

  const entries = await db
    .select({
      id: mealPlanEntries.id,
      recipeId: mealPlanEntries.recipeId,
      portions: mealPlanEntries.portions,
    })
    .from(mealPlanEntries)
    .innerJoin(mealPlans, eq(mealPlanEntries.planId, mealPlans.id))
    .where(
      and(
        eq(mealPlans.userId, userId),
        ne(mealPlans.status, "archived"),
        eq(mealPlanEntries.status, "planned"),
        eq(mealPlanEntries.kind, "recipe"),
        isNotNull(mealPlanEntries.recipeId),
      ),
    )
    .orderBy(
      asc(mealPlans.weekStart),
      asc(mealPlanEntries.day),
      asc(mealPlanEntries.slot),
      asc(mealPlanEntries.sortOrder),
    );

  const recipeIds = [
    ...new Set(entries.flatMap((entry) => (entry.recipeId ? [entry.recipeId] : []))),
  ];
  const entryIds = entries.map((entry) => entry.id);

  const [recipeRows, lineRows, catalogue, lots, swapRows] = await Promise.all([
    recipeIds.length === 0
      ? []
      : db
          .select({ id: recipes.id, servings: recipes.servings })
          .from(recipes)
          .where(and(eq(recipes.userId, userId), inArray(recipes.id, recipeIds))),
    recipeIds.length === 0
      ? []
      : db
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
    db.select().from(stockEntries).where(eq(stockEntries.userId, userId)),
    entryIds.length === 0
      ? []
      : db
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

  const recipeMap = new Map(
    recipeRows.map((recipe) => [
      recipe.id,
      {
        servings: recipe.servings,
        lines: lineRows
          .filter((line) => line.recipeId === recipe.id)
          .map((line) => ({
            ingredientId: line.ingredientId,
            quantity: line.quantity,
            unit: line.unit !== null && isUnitCode(line.unit) ? line.unit : null,
            optional: line.optional,
            label: line.label,
          })),
      },
    ]),
  );

  const swapsByEntry = new Map<string, Map<string, string>>();
  for (const swap of swapRows) {
    const map = swapsByEntry.get(swap.entryId) ?? new Map<string, string>();
    map.set(swap.ingredientId, swap.substituteId);
    swapsByEntry.set(swap.entryId, map);
  }

  const claims: ReservationClaim[] = [];
  for (const entry of entries) {
    if (!entry.recipeId) continue;
    const { requirements } = planRequirements(
      [
        {
          recipeId: entry.recipeId,
          portions: entry.portions,
          substitutions: swapsByEntry.get(entry.id) ?? new Map<string, string>(),
        },
      ],
      recipeMap,
      ingredientMap,
    );
    claims.push({
      entryId: entry.id,
      requirements: new Map(requirements.map((item) => [item.ingredientId, item.amount])),
    });
  }

  const balances = new Map<string, number>();
  for (const lot of lots) {
    balances.set(
      lot.ingredientId,
      roundAmount((balances.get(lot.ingredientId) ?? 0) + lot.quantity),
    );
  }

  const allocations = allocateReservations(claims, balances);

  await db.transaction(async (tx) => {
    await tx.delete(planReservations).where(eq(planReservations.userId, userId));
    if (allocations.length > 0) {
      await tx.insert(planReservations).values(
        allocations.map((allocation) => ({
          userId,
          planEntryId: allocation.entryId,
          ingredientId: allocation.ingredientId,
          required: allocation.required,
          reserved: allocation.reserved,
        })),
      );
    }
  });
}

/** Reserved quantity per ingredient, optionally ignoring some plan entries. */
export async function reservedByIngredient(
  userId: string,
  excludeEntryIds: readonly string[] = [],
): Promise<Map<string, number>> {
  const conditions = [eq(planReservations.userId, userId)];
  if (excludeEntryIds.length > 0) {
    conditions.push(notInArray(planReservations.planEntryId, [...excludeEntryIds]));
  }

  const rows = await getDb()
    .select({
      ingredientId: planReservations.ingredientId,
      reserved: planReservations.reserved,
    })
    .from(planReservations)
    .where(and(...conditions));

  const totals = new Map<string, number>();
  for (const row of rows) {
    totals.set(row.ingredientId, roundAmount((totals.get(row.ingredientId) ?? 0) + row.reserved));
  }
  return totals;
}

/** Ingredients a meal needs but could not reserve, keyed by plan entry id. */
export async function shortIngredientsByEntry(
  userId: string,
  entryIds: readonly string[],
): Promise<Map<string, number>> {
  if (entryIds.length === 0) return new Map();

  const rows = await getDb()
    .select({
      entryId: planReservations.planEntryId,
      required: planReservations.required,
      reserved: planReservations.reserved,
    })
    .from(planReservations)
    .where(
      and(
        eq(planReservations.userId, userId),
        inArray(planReservations.planEntryId, [...entryIds]),
      ),
    );

  const short = new Map<string, number>();
  for (const row of rows) {
    if (row.reserved < row.required) {
      short.set(row.entryId, (short.get(row.entryId) ?? 0) + 1);
    }
  }
  return short;
}

/** What this specific meal has reserved, in base units, by ingredient. */
export async function reservedForEntry(entryId: string): Promise<Map<string, number>> {
  const rows = await getDb()
    .select({
      ingredientId: planReservations.ingredientId,
      reserved: planReservations.reserved,
    })
    .from(planReservations)
    .where(eq(planReservations.planEntryId, entryId));

  return new Map(rows.map((row) => [row.ingredientId, row.reserved]));
}
