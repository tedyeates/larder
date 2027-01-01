"use server";

import { and, eq, inArray, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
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
import { daysBetween } from "@/domain/dates";
import { availablePortions, leftoverStatusForPortions } from "@/domain/leftovers";
import { convertBetweenIngredients, isUnitCode, toBase, type UnitCode } from "@/domain/units";
import { auth } from "@/lib/auth/server";
import { ensurePlan } from "@/lib/plan";
import { rebalanceReservations } from "@/lib/reservations";
import { getOrCreateAppUser } from "@/lib/users";

const weekInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const slotInput = z.enum(["breakfast", "lunch", "dinner"]);

async function context() {
  const { data: session } = await auth.getSession();
  if (!session?.user) return null;
  return getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
}

export interface PlanActionResult {
  readonly error?: string;
  readonly message?: string;
}

const addRecipeInput = z.object({
  week: weekInput,
  day: weekInput,
  slot: slotInput,
  recipeId: z.uuid(),
  portions: z.coerce.number().positive().max(24),
});

/** Append after the dishes already in this slot. */
async function nextSortOrder(
  planId: string,
  day: string,
  slot: "breakfast" | "lunch" | "dinner",
): Promise<number> {
  const rows = await getDb()
    .select({ sortOrder: mealPlanEntries.sortOrder })
    .from(mealPlanEntries)
    .where(
      and(
        eq(mealPlanEntries.planId, planId),
        eq(mealPlanEntries.day, day),
        eq(mealPlanEntries.slot, slot),
      ),
    );
  return rows.reduce((highest, row) => Math.max(highest, row.sortOrder), -1) + 1;
}

export async function addRecipeToPlan(input: unknown): Promise<PlanActionResult> {
  const parsed = addRecipeInput.safeParse(input);
  if (!parsed.success) return { error: "Pick a recipe and a portion count." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [recipe] = await db
    .select({ id: recipes.id, title: recipes.title })
    .from(recipes)
    .where(and(eq(recipes.id, parsed.data.recipeId), eq(recipes.userId, user.id)))
    .limit(1);
  if (!recipe) return { error: "That recipe isn't yours." };

  const planId = await ensurePlan(user.id, parsed.data.week);

  // Adding the same dish to the same slot again adjusts its portions; a
  // different dish is appended so a main and a side can share a meal.
  const [existing] = await db
    .select({ id: mealPlanEntries.id })
    .from(mealPlanEntries)
    .where(
      and(
        eq(mealPlanEntries.planId, planId),
        eq(mealPlanEntries.day, parsed.data.day),
        eq(mealPlanEntries.slot, parsed.data.slot),
        eq(mealPlanEntries.kind, "recipe"),
        eq(mealPlanEntries.recipeId, recipe.id),
        eq(mealPlanEntries.status, "planned"),
      ),
    )
    .limit(1);

  if (existing) {
    await db
      .update(mealPlanEntries)
      .set({ portions: parsed.data.portions, status: "planned", cookEventId: null })
      .where(eq(mealPlanEntries.id, existing.id));
  } else {
    await db.insert(mealPlanEntries).values({
      planId,
      day: parsed.data.day,
      slot: parsed.data.slot,
      kind: "recipe",
      recipeId: recipe.id,
      portions: parsed.data.portions,
      status: "planned",
      sortOrder: await nextSortOrder(planId, parsed.data.day, parsed.data.slot),
    });
  }

  await rebalanceReservations(user.id);
  revalidatePath(`/plan/${parsed.data.week}`);
  return { message: `${recipe.title} added.` };
}

const addLeftoverInput = z.object({
  week: weekInput,
  day: weekInput,
  slot: slotInput,
  leftoverId: z.uuid(),
  portions: z.coerce.number().positive().max(24),
});

export async function addLeftoverToPlan(input: unknown): Promise<PlanActionResult> {
  const parsed = addLeftoverInput.safeParse(input);
  if (!parsed.success) return { error: "Pick a leftover and a portion count." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [batch] = await db
    .select()
    .from(leftovers)
    .where(and(eq(leftovers.id, parsed.data.leftoverId), eq(leftovers.userId, user.id)))
    .limit(1);
  if (!batch) return { error: "That leftover is gone." };

  const reserved = await db
    .select({ portions: mealPlanEntries.portions })
    .from(mealPlanEntries)
    .where(
      and(
        eq(mealPlanEntries.leftoverId, batch.id),
        eq(mealPlanEntries.kind, "leftover"),
        eq(mealPlanEntries.status, "planned"),
      ),
    );
  const available = availablePortions(
    batch.portions,
    reserved.reduce((total, row) => total + row.portions, 0),
  );
  if (available < parsed.data.portions) {
    return { error: `Only ${Math.max(0, available)} portion(s) available.` };
  }

  const planId = await ensurePlan(user.id, parsed.data.week);
  const sortOrder = await nextSortOrder(planId, parsed.data.day, parsed.data.slot);

  await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: mealPlanEntries.id, portions: mealPlanEntries.portions })
      .from(mealPlanEntries)
      .where(
        and(
          eq(mealPlanEntries.planId, planId),
          eq(mealPlanEntries.day, parsed.data.day),
          eq(mealPlanEntries.slot, parsed.data.slot),
          eq(mealPlanEntries.kind, "leftover"),
          eq(mealPlanEntries.leftoverId, batch.id),
          eq(mealPlanEntries.status, "planned"),
        ),
      )
      .limit(1);

    if (existing) {
      await tx
        .update(mealPlanEntries)
        .set({ portions: existing.portions + parsed.data.portions })
        .where(eq(mealPlanEntries.id, existing.id));
    } else {
      await tx.insert(mealPlanEntries).values({
        planId,
        day: parsed.data.day,
        slot: parsed.data.slot,
        kind: "leftover",
        leftoverId: batch.id,
        portions: parsed.data.portions,
        status: "planned",
        sortOrder,
      });
    }
  });

  revalidatePath(`/plan/${parsed.data.week}`);
  return { message: `${batch.label} set aside.` };
}

const plannedLeftoverInput = z.object({
  week: weekInput,
  day: weekInput,
  slot: slotInput,
  recipeId: z.uuid(),
  portions: z.coerce.number().positive().max(24),
});

/**
 * Reserve a future leftover slot against a cook that is already on the plan.
 * It deducts nothing yet, but it is bounded by that cook's portions, so you
 * cannot schedule five portions out of a two-portion dinner.
 */
export async function addPlannedLeftover(input: unknown): Promise<PlanActionResult> {
  const parsed = plannedLeftoverInput.safeParse(input);
  if (!parsed.success) return { error: "Pick a dish and a portion count." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [recipe] = await db
    .select({ id: recipes.id, title: recipes.title })
    .from(recipes)
    .where(and(eq(recipes.id, parsed.data.recipeId), eq(recipes.userId, user.id)))
    .limit(1);
  if (!recipe) return { error: "That recipe isn't yours." };

  const planId = await ensurePlan(user.id, parsed.data.week);

  const cooks = await db
    .select()
    .from(mealPlanEntries)
    .where(
      and(
        eq(mealPlanEntries.planId, planId),
        eq(mealPlanEntries.kind, "recipe"),
        eq(mealPlanEntries.recipeId, recipe.id),
      ),
    )
    .orderBy(mealPlanEntries.day);

  const usable = cooks.filter((cook) => cook.status !== "skipped");
  if (usable.length === 0) {
    return {
      error: `Add ${recipe.title} as a meal first — leftovers have to come from a cook.`,
    };
  }

  const firstDay = usable[0]?.day;
  if (firstDay !== undefined && daysBetween(firstDay, parsed.data.day) < 0) {
    return { error: "Leftovers can't be eaten before the dish is cooked." };
  }

  // One portion of each cook is eaten on the night; the rest can be earmarked.
  const capacity = usable.reduce((total, cook) => total + Math.max(0, cook.portions - 1), 0);

  const existing = await db
    .select()
    .from(mealPlanEntries)
    .where(
      and(
        eq(mealPlanEntries.planId, planId),
        eq(mealPlanEntries.kind, "leftover"),
        eq(mealPlanEntries.recipeId, recipe.id),
        eq(mealPlanEntries.status, "planned"),
        isNull(mealPlanEntries.leftoverId),
      ),
    );

  const alreadyPlanned = existing.reduce((total, row) => total + row.portions, 0);

  const available = capacity - alreadyPlanned;
  if (parsed.data.portions > available) {
    return {
      error:
        available <= 0
          ? `Nothing spare from ${recipe.title} — one portion of each cook is eaten on the night.`
          : `Only ${available} portion(s) spare from ${recipe.title}.`,
    };
  }

  const sameSlot = existing.find(
    (row) => row.day === parsed.data.day && row.slot === parsed.data.slot,
  );

  if (sameSlot) {
    await db
      .update(mealPlanEntries)
      .set({ portions: sameSlot.portions + parsed.data.portions })
      .where(eq(mealPlanEntries.id, sameSlot.id));
  } else {
    await db.insert(mealPlanEntries).values({
      planId,
      day: parsed.data.day,
      slot: parsed.data.slot,
      kind: "leftover",
      recipeId: recipe.id,
      leftoverId: null,
      portions: parsed.data.portions,
      status: "planned",
      sortOrder: await nextSortOrder(planId, parsed.data.day, parsed.data.slot),
    });
  }

  revalidatePath(`/plan/${parsed.data.week}`);
  return { message: `${recipe.title} planned as leftovers.` };
}

const substitutionInput = z.object({
  entryId: z.uuid(),
  ingredientId: z.uuid(),
  /** Null (or the same ingredient) removes the swap. */
  substituteId: z.uuid().nullable(),
});

/**
 * Swap one ingredient for a single planned meal. The recipe is untouched. A
 * swap is rejected when the substitute cannot be measured in the recipe's
 * units, because the cook and shopping list must stay exact.
 */
export async function setPlanSubstitution(input: unknown): Promise<PlanActionResult> {
  const parsed = substitutionInput.safeParse(input);
  if (!parsed.success) return { error: "That swap request was malformed." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [entry] = await db
    .select({
      id: mealPlanEntries.id,
      kind: mealPlanEntries.kind,
      recipeId: mealPlanEntries.recipeId,
      status: mealPlanEntries.status,
      week: mealPlans.weekStart,
    })
    .from(mealPlanEntries)
    .innerJoin(mealPlans, eq(mealPlanEntries.planId, mealPlans.id))
    .where(and(eq(mealPlanEntries.id, parsed.data.entryId), eq(mealPlans.userId, user.id)))
    .limit(1);
  if (!entry) return { error: "That meal isn't on your plan." };
  if (entry.kind !== "recipe" || entry.recipeId === null) {
    return { error: "Only a recipe can swap ingredients." };
  }
  if (entry.status !== "planned") {
    return { error: "This meal is already cooked; swaps only apply before cooking." };
  }

  if (parsed.data.substituteId === null || parsed.data.substituteId === parsed.data.ingredientId) {
    await db
      .delete(planSubstitutions)
      .where(
        and(
          eq(planSubstitutions.planEntryId, entry.id),
          eq(planSubstitutions.ingredientId, parsed.data.ingredientId),
        ),
      );
    await rebalanceReservations(user.id);
    revalidatePath(`/plan/${entry.week}`);
    return { message: "Swap removed." };
  }

  const pair = await db
    .select({
      id: ingredients.id,
      name: ingredients.name,
      stockUnit: ingredients.stockUnit,
      gramsPer: ingredients.gramsPer,
    })
    .from(ingredients)
    .where(
      and(
        eq(ingredients.userId, user.id),
        inArray(ingredients.id, [parsed.data.ingredientId, parsed.data.substituteId]),
      ),
    );

  const original = pair.find((item) => item.id === parsed.data.ingredientId);
  const substitute = pair.find((item) => item.id === parsed.data.substituteId);
  if (!original || !substitute) return { error: "That ingredient isn't in your catalogue." };

  const lines = await db
    .select({ quantity: recipeIngredients.quantity, unit: recipeIngredients.unit })
    .from(recipeIngredients)
    .where(
      and(
        eq(recipeIngredients.recipeId, entry.recipeId),
        eq(recipeIngredients.ingredientId, original.id),
      ),
    );
  if (lines.length === 0) return { error: "That ingredient isn't part of this recipe." };

  const fromIngredient = {
    id: original.id,
    name: original.name,
    stockUnit: original.stockUnit as UnitCode,
    gramsPer: original.gramsPer ?? undefined,
  };
  const toIngredient = {
    id: substitute.id,
    name: substitute.name,
    stockUnit: substitute.stockUnit as UnitCode,
    gramsPer: substitute.gramsPer ?? undefined,
  };

  let measured = 0;
  for (const line of lines) {
    if (line.quantity === null || line.unit === null || !isUnitCode(line.unit)) continue;
    try {
      const amount = toBase(line.quantity, line.unit, fromIngredient);
      convertBetweenIngredients(amount, fromIngredient, toIngredient);
      measured += 1;
    } catch {
      return {
        error: `${substitute.name} can't be measured in ${line.unit} for this recipe. Add a gram weight to one of the ingredients first.`,
      };
    }
  }
  if (measured === 0) {
    return { error: "This ingredient has no measured lines, so a swap wouldn't change anything." };
  }

  await db
    .insert(planSubstitutions)
    .values({
      planEntryId: entry.id,
      ingredientId: original.id,
      substituteId: substitute.id,
    })
    .onConflictDoUpdate({
      target: [planSubstitutions.planEntryId, planSubstitutions.ingredientId],
      set: { substituteId: substitute.id },
    });

  await rebalanceReservations(user.id);
  revalidatePath(`/plan/${entry.week}`);
  return { message: `${substitute.name} instead of ${original.name} for this meal.` };
}

export async function clearPlanSubstitutions(entryId: string): Promise<PlanActionResult> {
  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [entry] = await db
    .select({ id: mealPlanEntries.id, week: mealPlans.weekStart })
    .from(mealPlanEntries)
    .innerJoin(mealPlans, eq(mealPlanEntries.planId, mealPlans.id))
    .where(and(eq(mealPlanEntries.id, entryId), eq(mealPlans.userId, user.id)))
    .limit(1);
  if (!entry) return { error: "That meal isn't on your plan." };

  await db.delete(planSubstitutions).where(eq(planSubstitutions.planEntryId, entry.id));
  await rebalanceReservations(user.id);
  revalidatePath(`/plan/${entry.week}`);
  return { message: "Swaps cleared." };
}

export async function activatePlan(week: unknown): Promise<PlanActionResult> {
  const parsed = weekInput.safeParse(week);
  if (!parsed.success) return { error: "That week doesn't look right." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [plan] = await db
    .select({ id: mealPlans.id })
    .from(mealPlans)
    .where(and(eq(mealPlans.userId, user.id), eq(mealPlans.weekStart, parsed.data)))
    .limit(1);
  if (!plan) return { error: "There's no plan for that week." };

  await db.update(mealPlans).set({ status: "active" }).where(eq(mealPlans.id, plan.id));
  await rebalanceReservations(user.id);
  revalidatePath(`/plan/${parsed.data}`);
  revalidatePath("/plan");
  return { message: "Plan activated." };
}

export async function discardDraft(week: unknown): Promise<PlanActionResult> {
  const parsed = weekInput.safeParse(week);
  if (!parsed.success) return { error: "That week doesn't look right." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [plan] = await db
    .select({ id: mealPlans.id })
    .from(mealPlans)
    .where(and(eq(mealPlans.userId, user.id), eq(mealPlans.weekStart, parsed.data)))
    .limit(1);
  if (!plan) return { error: "There's no plan for that week." };

  await db.transaction(async (tx) => {
    await tx
      .delete(mealPlanEntries)
      .where(and(eq(mealPlanEntries.planId, plan.id), eq(mealPlanEntries.createdBy, "agent")));

    const [remaining] = await tx
      .select({ id: mealPlanEntries.id })
      .from(mealPlanEntries)
      .where(eq(mealPlanEntries.planId, plan.id))
      .limit(1);

    if (remaining) {
      await tx.update(mealPlans).set({ status: "active" }).where(eq(mealPlans.id, plan.id));
    } else {
      await tx.delete(mealPlans).where(eq(mealPlans.id, plan.id));
    }
  });

  await rebalanceReservations(user.id);
  revalidatePath(`/plan/${parsed.data}`);
  revalidatePath("/plan");
  return { message: "Draft discarded." };
}

export async function discardLeftover(leftoverId: string): Promise<PlanActionResult> {
  const user = await context();
  if (!user) return { error: "You are signed out." };
  const db = getDb();

  const [batch] = await db
    .select({ id: leftovers.id, status: leftovers.status })
    .from(leftovers)
    .where(and(eq(leftovers.id, leftoverId), eq(leftovers.userId, user.id)))
    .limit(1);
  if (!batch) return { error: "That leftover is gone." };
  if (batch.status === "discarded") return { error: "That leftover was already discarded." };
  if (batch.status === "eaten") return { error: "That leftover has already been eaten." };

  // A planned meal can point at this batch from a week you aren't looking at.
  // Refusing would leave the batch on every plan page with no visible way to
  // remove it, so discard also releases those meals (they stay in history as
  // skipped).
  const released = await db.transaction(async (tx) => {
    const skipped = await tx
      .update(mealPlanEntries)
      .set({ status: "skipped" })
      .where(and(eq(mealPlanEntries.leftoverId, leftoverId), eq(mealPlanEntries.status, "planned")))
      .returning({ id: mealPlanEntries.id });

    await tx
      .update(leftovers)
      .set({ portions: 0, status: "discarded" })
      .where(eq(leftovers.id, leftoverId));

    return skipped.length;
  });

  revalidatePath("/plan/[week]", "page");
  return {
    message:
      released > 0
        ? `Leftover discarded and ${released} planned meal(s) released.`
        : "Leftover discarded.",
  };
}

const portionsInput = z.object({
  leftoverId: z.uuid(),
  portions: z.coerce.number().min(0).max(48),
});

/**
 * Set how many portions are left in a cooked batch. The cooking list uses this
 * as an up/down stepper: eating a portion decrements it, and correcting a
 * miscount increments it. Nothing touches the pantry — the ingredients were
 * deducted when the dish was cooked.
 */
export async function setLeftoverPortions(input: unknown): Promise<PlanActionResult> {
  const parsed = portionsInput.safeParse(input);
  if (!parsed.success) return { error: "That portion count doesn't look right." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [batch] = await db
    .select({ id: leftovers.id, status: leftovers.status })
    .from(leftovers)
    .where(and(eq(leftovers.id, parsed.data.leftoverId), eq(leftovers.userId, user.id)))
    .limit(1);
  if (!batch) return { error: "That leftover is gone." };
  if (batch.status === "discarded") return { error: "That leftover was discarded." };

  const portions = Math.round(parsed.data.portions * 2) / 2;
  await db
    .update(leftovers)
    .set({ portions, status: leftoverStatusForPortions(portions) })
    .where(eq(leftovers.id, batch.id));

  revalidatePath("/plan/[week]", "page");
  return {
    message: portions <= 0 ? "No portions left." : `${portions} portion(s) left.`,
  };
}

export async function skipPlanEntry(entryId: string): Promise<PlanActionResult> {
  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [row] = await db
    .select({
      id: mealPlanEntries.id,
      status: mealPlanEntries.status,
      week: mealPlans.weekStart,
    })
    .from(mealPlanEntries)
    .innerJoin(mealPlans, eq(mealPlanEntries.planId, mealPlans.id))
    .where(and(eq(mealPlanEntries.id, entryId), eq(mealPlans.userId, user.id)))
    .limit(1);
  if (!row) return { error: "That entry is gone." };
  if (row.status === "skipped") return { message: "That meal is already skipped." };
  if (row.status !== "planned") return { error: "Only planned meals can be skipped." };

  await db
    .update(mealPlanEntries)
    .set({ status: "skipped" })
    .where(eq(mealPlanEntries.id, entryId));
  await rebalanceReservations(user.id);

  revalidatePath("/plan/[week]", "page");
  revalidatePath("/plan");
  revalidatePath("/shop");
  revalidatePath("/pantry");
  return { message: "Meal skipped; its ingredients are free for other meals." };
}

export async function removePlanEntry(entryId: string): Promise<PlanActionResult> {
  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [row] = await db
    .select({
      id: mealPlanEntries.id,
      week: mealPlans.weekStart,
    })
    .from(mealPlanEntries)
    .innerJoin(mealPlans, eq(mealPlanEntries.planId, mealPlans.id))
    .where(and(eq(mealPlanEntries.id, entryId), eq(mealPlans.userId, user.id)))
    .limit(1);
  if (!row) return { error: "That entry is gone." };

  await db.delete(mealPlanEntries).where(eq(mealPlanEntries.id, entryId));

  await rebalanceReservations(user.id);
  revalidatePath(`/plan/${row.week}`);
  return { message: "Removed." };
}
