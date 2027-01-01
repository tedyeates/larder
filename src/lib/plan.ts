import { and, eq, inArray, ne } from "drizzle-orm";
import { getDb } from "@/db";
import {
  ingredients,
  leftovers,
  mealPlanEntries,
  mealPlans,
  planSubstitutions,
  recipeIngredients,
  recipes,
} from "@/db/schema";
import { startOfWeek, todayIso } from "@/domain/dates";
import { availablePortions } from "@/domain/leftovers";
import type { Slot } from "@/domain/slots";
import { roundAmount } from "@/domain/units";
import { rebalanceReservations, shortIngredientsByEntry } from "@/lib/reservations";

export { SLOTS, type Slot } from "@/domain/slots";

export type EntryStatus = "planned" | "cooked" | "eaten" | "skipped";

export interface PlanSubstitutionView {
  readonly ingredientId: string;
  readonly substituteId: string;
  readonly substituteName: string;
}

export interface PlanEntryView {
  readonly id: string;
  readonly day: string;
  readonly slot: Slot;
  readonly kind: "recipe" | "leftover";
  readonly recipeId: string | null;
  readonly leftoverId: string | null;
  readonly cookEventId: string | null;
  readonly title: string;
  readonly portions: number;
  readonly status: EntryStatus;
  readonly createdBy: "manual" | "agent";
  /** Ingredients this particular meal swaps, keyed by the recipe's original id. */
  readonly substitutions: readonly PlanSubstitutionView[];
  /** Planning instructions carried by the recipe, for agents. */
  readonly aiNotes?: string | null;
  /** Ingredients this meal needs but could not reserve from the pantry. */
  readonly shortIngredients: number;
}

export interface WeekView {
  readonly week: string;
  readonly planId: string | null;
  readonly status: "draft" | "active" | "archived";
  readonly entries: readonly PlanEntryView[];
}

export function currentWeek(): string {
  return startOfWeek(todayIso());
}

export async function loadWeek(
  userId: string,
  week: string,
  options: { rebalance?: boolean } = {},
): Promise<WeekView> {
  if (options.rebalance !== false) {
    await rebalanceReservations(userId);
  }

  const db = getDb();
  const [plan] = await db
    .select()
    .from(mealPlans)
    .where(and(eq(mealPlans.userId, userId), eq(mealPlans.weekStart, week)))
    .limit(1);

  if (!plan) return { week, planId: null, status: "active", entries: [] };

  const rows = await db
    .select({
      id: mealPlanEntries.id,
      day: mealPlanEntries.day,
      slot: mealPlanEntries.slot,
      kind: mealPlanEntries.kind,
      recipeId: mealPlanEntries.recipeId,
      leftoverId: mealPlanEntries.leftoverId,
      cookEventId: mealPlanEntries.cookEventId,
      portions: mealPlanEntries.portions,
      status: mealPlanEntries.status,
      createdBy: mealPlanEntries.createdBy,
      recipeTitle: recipes.title,
      recipeNotes: recipes.aiNotes,
      leftoverLabel: leftovers.label,
      leftoverRecipeId: leftovers.recipeId,
    })
    .from(mealPlanEntries)
    .leftJoin(recipes, eq(mealPlanEntries.recipeId, recipes.id))
    .leftJoin(leftovers, eq(mealPlanEntries.leftoverId, leftovers.id))
    .where(eq(mealPlanEntries.planId, plan.id))
    .orderBy(mealPlanEntries.day, mealPlanEntries.slot, mealPlanEntries.sortOrder);

  const entryIds = rows.map((row) => row.id);
  const shortByEntry = await shortIngredientsByEntry(userId, entryIds);
  const substitutionRows =
    entryIds.length === 0
      ? []
      : await db
          .select({
            entryId: planSubstitutions.planEntryId,
            ingredientId: planSubstitutions.ingredientId,
            substituteId: planSubstitutions.substituteId,
            substituteName: ingredients.name,
          })
          .from(planSubstitutions)
          .innerJoin(ingredients, eq(planSubstitutions.substituteId, ingredients.id))
          .where(inArray(planSubstitutions.planEntryId, entryIds));

  const byEntry = new Map<string, PlanSubstitutionView[]>();
  for (const substitution of substitutionRows) {
    const list = byEntry.get(substitution.entryId) ?? [];
    list.push({
      ingredientId: substitution.ingredientId,
      substituteId: substitution.substituteId,
      substituteName: substitution.substituteName,
    });
    byEntry.set(substitution.entryId, list);
  }

  return {
    week,
    planId: plan.id,
    status: plan.status,
    entries: rows.map<PlanEntryView>((row) => ({
      id: row.id,
      day: row.day,
      slot: row.slot,
      kind: row.kind,
      recipeId: row.recipeId ?? row.leftoverRecipeId,
      leftoverId: row.leftoverId,
      cookEventId: row.cookEventId,
      title: row.recipeTitle ?? row.leftoverLabel ?? "Meal",
      portions: row.portions,
      status: row.status,
      createdBy: row.createdBy,
      substitutions: byEntry.get(row.id) ?? [],
      aiNotes: row.recipeNotes,
      shortIngredients: shortByEntry.get(row.id) ?? 0,
    })),
  };
}

export async function ensurePlan(userId: string, week: string): Promise<string> {
  const db = getDb();
  const [existing] = await db
    .select({ id: mealPlans.id })
    .from(mealPlans)
    .where(and(eq(mealPlans.userId, userId), eq(mealPlans.weekStart, week)))
    .limit(1);
  if (existing) return existing.id;

  const [created] = await db
    .insert(mealPlans)
    .values({ userId, weekStart: week, status: "active", createdBy: "manual" })
    .returning({ id: mealPlans.id });
  if (!created) throw new Error("Could not create the week");
  return created.id;
}

export interface RecipeOption {
  readonly id: string;
  readonly title: string;
  readonly servings: number;
}

export async function listRecipeOptions(userId: string): Promise<RecipeOption[]> {
  return getDb()
    .select({ id: recipes.id, title: recipes.title, servings: recipes.servings })
    .from(recipes)
    .where(eq(recipes.userId, userId))
    .orderBy(recipes.title);
}

export interface SwapLine {
  readonly recipeId: string;
  readonly ingredientId: string;
  readonly ingredientName: string;
  readonly label: string;
  readonly quantity: number | null;
  readonly unit: string | null;
}

/** Matched recipe lines that a single meal may swap. */
export async function listSwapLines(userId: string): Promise<SwapLine[]> {
  return getDb()
    .select({
      recipeId: recipeIngredients.recipeId,
      ingredientId: recipeIngredients.ingredientId,
      ingredientName: ingredients.name,
      label: recipeIngredients.rawText,
      quantity: recipeIngredients.quantity,
      unit: recipeIngredients.unit,
    })
    .from(recipeIngredients)
    .innerJoin(recipes, eq(recipeIngredients.recipeId, recipes.id))
    .innerJoin(ingredients, eq(recipeIngredients.ingredientId, ingredients.id))
    .where(eq(recipes.userId, userId))
    .orderBy(recipeIngredients.recipeId, recipeIngredients.sortOrder)
    .then((rows) =>
      rows.flatMap((row) =>
        row.ingredientId === null
          ? []
          : [
              {
                recipeId: row.recipeId,
                ingredientId: row.ingredientId,
                ingredientName: row.ingredientName,
                label: row.label,
                quantity: row.quantity,
                unit: row.unit,
              },
            ],
      ),
    );
}

export interface IngredientOption {
  readonly id: string;
  readonly name: string;
  readonly stockUnit: string;
  readonly aliases: readonly string[];
}

export async function listIngredientOptions(userId: string): Promise<IngredientOption[]> {
  return getDb()
    .select({
      id: ingredients.id,
      name: ingredients.name,
      stockUnit: ingredients.stockUnit,
      aliases: ingredients.aliases,
    })
    .from(ingredients)
    .where(eq(ingredients.userId, userId))
    .orderBy(ingredients.name)
    .then((rows) => rows.map((row) => ({ ...row, aliases: row.aliases ?? [] })));
}

export interface LeftoverOption {
  readonly id: string;
  readonly label: string;
  /** The physical batch: what is actually sitting in the fridge. */
  readonly portions: number;
  /** Portions already promised to planned leftover meals. */
  readonly reserved: number;
  /** Portions that can still be added to the plan. */
  readonly available: number;
  readonly storedAt: string;
  readonly bestBefore: string | null;
  readonly recipeId: string | null;
  readonly cookEventId: string | null;
  readonly status: "available" | "reserved" | "eaten";
}

/**
 * Leftover batches. `portions` is the physical count, so the cooking list's
 * stepper starts at the amount actually cooked and eating a portion lowers it.
 * Planned leftover meals are a separate claim (`reserved`) that only limits how
 * many more portions can be planned, not what is in the fridge.
 *
 * `includeReserved` also returns full and empty batches — the cooking list needs
 * those so a cooked dish keeps its stepper even once every portion is spoken for
 * or eaten.
 */
export async function listLeftovers(
  userId: string,
  options: { includeReserved?: boolean } = {},
): Promise<LeftoverOption[]> {
  const db = getDb();
  const rows = await db
    .select({
      id: leftovers.id,
      label: leftovers.label,
      portions: leftovers.portions,
      storedAt: leftovers.storedAt,
      bestBefore: leftovers.bestBefore,
      recipeId: leftovers.recipeId,
      cookEventId: leftovers.cookEventId,
    })
    .from(leftovers)
    .where(and(eq(leftovers.userId, userId), ne(leftovers.status, "discarded")))
    .orderBy(leftovers.storedAt);

  if (rows.length === 0) return [];

  const reservations = await db
    .select({ leftoverId: mealPlanEntries.leftoverId, portions: mealPlanEntries.portions })
    .from(mealPlanEntries)
    .where(
      and(
        inArray(
          mealPlanEntries.leftoverId,
          rows.map((row) => row.id),
        ),
        eq(mealPlanEntries.kind, "leftover"),
        eq(mealPlanEntries.status, "planned"),
      ),
    );

  const reservedByBatch = new Map<string, number>();
  for (const reservation of reservations) {
    if (reservation.leftoverId === null) continue;
    reservedByBatch.set(
      reservation.leftoverId,
      roundAmount((reservedByBatch.get(reservation.leftoverId) ?? 0) + reservation.portions),
    );
  }

  return rows
    .map((row) => {
      const portions = roundAmount(row.portions);
      const reserved = reservedByBatch.get(row.id) ?? 0;
      const available = availablePortions(portions, reserved);
      return {
        ...row,
        portions,
        reserved,
        available,
        status:
          portions <= 0
            ? ("eaten" as const)
            : available <= 0
              ? ("reserved" as const)
              : ("available" as const),
      };
    })
    .filter((row) => options.includeReserved === true || row.available > 0);
}

export interface AddTarget {
  readonly week: string;
  readonly day: string;
  readonly slot: Slot;
}

/**
 * Where a quick "Add to plan" lands: today, in the first free slot. The user
 * can still move it afterwards, but the common case (planning tonight's dinner
 * while reading a recipe) needs no date picking.
 */
export async function defaultAddTarget(
  userId: string,
  today: string = todayIso(),
): Promise<AddTarget> {
  const week = startOfWeek(today);
  const view = await loadWeek(userId, week, { rebalance: false });
  const taken = new Set(
    view.entries
      .filter((entry) => entry.day === today && entry.status === "planned")
      .map((entry) => entry.slot),
  );
  // Lunch and dinner stay the quick-add default; breakfast is the fallback
  // when both are already planned.
  const slot =
    (["lunch", "dinner", "breakfast"] as const).find((candidate) => !taken.has(candidate)) ??
    "dinner";
  return { week, day: today, slot };
}

export function weekDays(week: string): string[] {
  const base = new Date(`${week}T00:00:00Z`).getTime();
  return Array.from({ length: 7 }, (_, index) =>
    new Date(base + index * 86_400_000).toISOString().slice(0, 10),
  );
}

export interface PlannedCook {
  readonly recipeId: string;
  readonly title: string;
  readonly day: string;
  /** Portions this week intends to cook. */
  readonly portions: number;
  /** How many cooks are planned; one portion of each is eaten on the night. */
  readonly cooks: number;
  /** Portions realistically available to earmark: portions minus one per cook. */
  readonly capacity: number;
  /** Portions already earmarked as planned leftovers. */
  readonly reserved: number;
}

/**
 * The cooks on this week's plan, and how much of each is already promised to a
 * future leftover slot. Cooking twice stacks: two two-portion dinners leave two
 * portions once one is eaten on each night.
 */
export function derivePlannedCooks(entries: readonly PlanEntryView[]): PlannedCook[] {
  const cooks = new Map<
    string,
    { recipeId: string; title: string; day: string; portions: number; cooks: number }
  >();

  for (const entry of entries) {
    if (entry.kind !== "recipe" || entry.status !== "planned" || entry.recipeId === null) continue;
    const existing = cooks.get(entry.recipeId);
    if (existing) {
      cooks.set(entry.recipeId, {
        ...existing,
        portions: existing.portions + entry.portions,
        cooks: existing.cooks + 1,
      });
    } else {
      cooks.set(entry.recipeId, {
        recipeId: entry.recipeId,
        title: entry.title,
        day: entry.day,
        portions: entry.portions,
        cooks: 1,
      });
    }
  }

  const reserved = new Map<string, number>();
  for (const entry of entries) {
    if (
      entry.kind !== "leftover" ||
      entry.leftoverId !== null ||
      entry.recipeId === null ||
      entry.status !== "planned"
    ) {
      continue;
    }
    reserved.set(entry.recipeId, (reserved.get(entry.recipeId) ?? 0) + entry.portions);
  }

  return [...cooks.values()].map((cook) => ({
    ...cook,
    capacity: Math.max(0, cook.portions - cook.cooks),
    reserved: reserved.get(cook.recipeId) ?? 0,
  }));
}

export interface PlanSummary {
  /** Actual cooking entries, not leftover meals. */
  readonly cooks: number;
  /** Portions cooked but not yet earmarked as leftovers. */
  readonly sparePortions: number;
  /** Meals planned to eat leftovers, whether cooked yet or not. */
  readonly leftoverMeals: number;
}

/** Split the plan into "what I cook" and "what I reheat" for the header. */
export function summarizePlan(entries: readonly PlanEntryView[]): PlanSummary {
  const cooks = derivePlannedCooks(entries);
  return {
    cooks: cooks.reduce((total, cook) => total + cook.cooks, 0),
    sparePortions: cooks.reduce(
      (total, cook) => total + Math.max(0, cook.capacity - cook.reserved),
      0,
    ),
    leftoverMeals: entries.filter(
      (entry) => entry.kind === "leftover" && entry.status === "planned",
    ).length,
  };
}
