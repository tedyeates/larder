"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import {
  cookEvents,
  ingredients,
  leftovers,
  mealPlanEntries,
  mealPlans,
  planSubstitutions,
  recipeIngredients,
  recipes,
  stockEntries,
} from "@/db/schema";
import { addDays, todayIso } from "@/domain/dates";
import { planDeduction, type StockEntry } from "@/domain/ledger";
import { leftoverStatusForPortions, splitPortions } from "@/domain/leftovers";
import { type RecipeLine, scaleRecipe } from "@/domain/plan";
import { formatQuantity, isUnitCode, type UnitCode } from "@/domain/units";
import { auth } from "@/lib/auth/server";
import { rebalanceReservations, reservedForEntry } from "@/lib/reservations";
import { getOrCreateAppUser } from "@/lib/users";

const cookInput = z.object({
  entryId: z.uuid(),
});

export interface CookResult {
  readonly error?: string;
  readonly message?: string;
  readonly shortfalls?: readonly string[];
}

export async function cookEntry(input: unknown): Promise<CookResult> {
  const parsed = cookInput.safeParse(input);
  if (!parsed.success) return { error: "That cook request was malformed." };

  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  // A cook may only spend what this meal reserved. Recompute first so plans
  // written before reservations existed, or stock changed since, are current.
  await rebalanceReservations(user.id);

  const [entry] = await db
    .select({
      id: mealPlanEntries.id,
      planId: mealPlanEntries.planId,
      kind: mealPlanEntries.kind,
      recipeId: mealPlanEntries.recipeId,
      leftoverId: mealPlanEntries.leftoverId,
      portions: mealPlanEntries.portions,
      status: mealPlanEntries.status,
    })
    .from(mealPlanEntries)
    .innerJoin(mealPlans, eq(mealPlanEntries.planId, mealPlans.id))
    .where(and(eq(mealPlanEntries.id, parsed.data.entryId), eq(mealPlans.userId, user.id)))
    .limit(1);

  if (!entry) return { error: "That meal isn't on your plan." };
  if (entry.status !== "planned") return { error: "That meal is already done." };

  const today = todayIso();

  // A leftover is a meal with no deduction: the ingredients left the pantry
  // when it was cooked. Eating it takes the portions out of the batch, which is
  // the same count the cooking list's stepper shows.
  if (entry.kind === "leftover") {
    const leftoverId = entry.leftoverId;
    if (!leftoverId) {
      return { error: "That dish hasn't been cooked yet, so there are no leftovers to eat." };
    }

    await db.transaction(async (tx) => {
      const [batch] = await tx
        .select({ portions: leftovers.portions })
        .from(leftovers)
        .where(and(eq(leftovers.id, leftoverId), eq(leftovers.userId, user.id)))
        .limit(1);

      await tx
        .update(mealPlanEntries)
        .set({ status: "eaten" })
        .where(eq(mealPlanEntries.id, entry.id));

      if (!batch) return;
      const remaining = Math.max(0, batch.portions - Math.min(entry.portions, batch.portions));
      await tx
        .update(leftovers)
        .set({ portions: remaining, status: leftoverStatusForPortions(remaining) })
        .where(eq(leftovers.id, leftoverId));
    });

    revalidatePath("/plan/[week]", "page");
    revalidatePath("/pantry");
    return { message: "Eaten. Nothing came out of the pantry." };
  }

  if (!entry.recipeId) return { error: "That entry has no recipe." };

  const [recipe] = await db
    .select({ id: recipes.id, title: recipes.title, servings: recipes.servings })
    .from(recipes)
    .where(and(eq(recipes.id, entry.recipeId), eq(recipes.userId, user.id)))
    .limit(1);
  if (!recipe) return { error: "That recipe is gone." };

  const [lines, catalogue, lots, swaps, reserved] = await Promise.all([
    db.select().from(recipeIngredients).where(eq(recipeIngredients.recipeId, recipe.id)),
    db.select().from(ingredients).where(eq(ingredients.userId, user.id)),
    db.select().from(stockEntries).where(eq(stockEntries.userId, user.id)),
    db
      .select({
        ingredientId: planSubstitutions.ingredientId,
        substituteId: planSubstitutions.substituteId,
      })
      .from(planSubstitutions)
      .where(eq(planSubstitutions.planEntryId, entry.id)),
    reservedForEntry(entry.id),
  ]);

  const substitutionMap = new Map(swaps.map((swap) => [swap.ingredientId, swap.substituteId]));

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

  const recipeLines: RecipeLine[] = lines.map((line) => ({
    ingredientId: line.ingredientId,
    quantity: line.quantity,
    unit: line.unit !== null && isUnitCode(line.unit) ? line.unit : null,
    optional: line.isOptional,
    label: line.rawText,
  }));

  const scaled = scaleRecipe(
    recipeLines,
    { portions: entry.portions, recipeServings: recipe.servings },
    ingredientMap,
    substitutionMap,
  );

  const byIngredient = new Map<string, StockEntry[]>();
  for (const lot of lots) {
    const list = byIngredient.get(lot.ingredientId) ?? [];
    list.push({
      id: lot.id,
      ingredientId: lot.ingredientId,
      quantity: lot.quantity,
      acquiredAt: lot.acquiredAt,
      bestBefore: lot.bestBefore,
      reason: lot.reason,
    });
    byIngredient.set(lot.ingredientId, list);
  }

  const split = splitPortions(entry.portions, 0);
  const shortfalls: string[] = [];

  await db.transaction(async (tx) => {
    const [event] = await tx
      .insert(cookEvents)
      .values({
        userId: user.id,
        recipeId: recipe.id,
        recipeLabel: recipe.title,
        planEntryId: entry.id,
        portionsCooked: split.portionsCooked,
        eatenNow: split.eatenNow,
        cookedAt: today,
        shortfallCount: 0,
      })
      .returning({ id: cookEvents.id });
    if (!event) throw new Error("Could not record the cook");

    for (const requirement of scaled.requirements) {
      const item = ingredientMap.get(requirement.ingredientId);
      const reservedAmount = reserved.get(requirement.ingredientId) ?? 0;
      const toDeduct = Math.min(requirement.amount, reservedAmount);

      if (toDeduct <= 0) {
        if (item) {
          shortfalls.push(
            `${item.name}: needed ${formatQuantity(requirement.amount, item)}, nothing reserved`,
          );
        }
        continue;
      }

      const deduction = planDeduction(byIngredient.get(requirement.ingredientId) ?? [], toDeduct);

      for (const consumption of deduction.consumptions) {
        await tx.insert(stockEntries).values({
          userId: user.id,
          ingredientId: requirement.ingredientId,
          quantity: -consumption.amount,
          reason: "cook",
          acquiredAt: today,
          cookEventId: event.id,
        });
      }

      if (item) {
        if (toDeduct < requirement.amount) {
          shortfalls.push(
            `${item.name}: needed ${formatQuantity(requirement.amount, item)}, reserved ${formatQuantity(reservedAmount, item)}`,
          );
        } else if (deduction.shortfall > 0) {
          shortfalls.push(
            `${item.name}: needed ${formatQuantity(requirement.amount, item)}, had ${formatQuantity(deduction.available, item)}`,
          );
        }
      }
    }

    if (shortfalls.length > 0) {
      await tx
        .update(cookEvents)
        .set({ shortfallCount: shortfalls.length })
        .where(eq(cookEvents.id, event.id));
    }

    await tx
      .update(mealPlanEntries)
      .set({ status: "cooked", cookEventId: event.id })
      .where(eq(mealPlanEntries.id, entry.id));

    const reservations = await tx
      .select({ id: mealPlanEntries.id, portions: mealPlanEntries.portions })
      .from(mealPlanEntries)
      .where(
        and(
          eq(mealPlanEntries.planId, entry.planId),
          eq(mealPlanEntries.kind, "leftover"),
          eq(mealPlanEntries.recipeId, recipe.id),
          isNull(mealPlanEntries.leftoverId),
          eq(mealPlanEntries.status, "planned"),
        ),
      );

    let unclaimed = split.leftoverPortions;

    if (unclaimed > 0) {
      const [batch] = await tx
        .insert(leftovers)
        .values({
          userId: user.id,
          cookEventId: event.id,
          recipeId: recipe.id,
          label: recipe.title,
          // The whole cook goes into the fridge. Planned leftover meals point at
          // this batch but do not shrink it; eating is what takes portions out.
          portions: unclaimed,
          storedAt: today,
          bestBefore: addDays(today, 3),
          status: "available",
        })
        .returning({ id: leftovers.id });

      if (batch) {
        for (const reservation of reservations) {
          const take = Math.min(unclaimed, reservation.portions);
          if (take <= 0) {
            await tx
              .update(mealPlanEntries)
              .set({ status: "skipped" })
              .where(eq(mealPlanEntries.id, reservation.id));
            continue;
          }
          await tx
            .update(mealPlanEntries)
            .set({ leftoverId: batch.id, portions: take })
            .where(eq(mealPlanEntries.id, reservation.id));
          unclaimed -= take;
        }
      }
    } else {
      for (const reservation of reservations) {
        await tx
          .update(mealPlanEntries)
          .set({ status: "skipped" })
          .where(eq(mealPlanEntries.id, reservation.id));
      }
    }
  });

  // The cooked meal's claim is gone; let the remaining stock flow to the meals
  // that still need it.
  await rebalanceReservations(user.id);

  // Revalidate every plan week, not just the one being viewed. Cooking moves
  // leftovers into future weeks, so their pages are stale too.
  revalidatePath("/plan/[week]", "page");
  revalidatePath("/pantry");

  const leftoverNote =
    split.leftoverPortions > 0 ? ` ${split.leftoverPortions} portion(s) saved as leftovers.` : "";
  const shortfallNote = shortfalls.length > 0 ? ` Short: ${shortfalls.join("; ")}.` : "";

  return { message: `${recipe.title} cooked.${leftoverNote}${shortfallNote}`, shortfalls };
}

const eatInput = z.object({ entryId: z.uuid() });

/**
 * Eat a meal. A leftover meal eats the portions it planned; a cooked recipe
 * eats the one portion that dinner represents. Either way the batch in the
 * fridge goes down, which is what the cooking list's stepper shows.
 */
export async function eatEntry(input: unknown): Promise<CookResult> {
  const parsed = eatInput.safeParse(input);
  if (!parsed.success) return { error: "That eat request was malformed." };

  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  const [entry] = await db
    .select({
      id: mealPlanEntries.id,
      kind: mealPlanEntries.kind,
      leftoverId: mealPlanEntries.leftoverId,
      cookEventId: mealPlanEntries.cookEventId,
      portions: mealPlanEntries.portions,
      status: mealPlanEntries.status,
      week: mealPlans.weekStart,
    })
    .from(mealPlanEntries)
    .innerJoin(mealPlans, eq(mealPlanEntries.planId, mealPlans.id))
    .where(and(eq(mealPlanEntries.id, parsed.data.entryId), eq(mealPlans.userId, user.id)))
    .limit(1);

  if (!entry) return { error: "That meal isn't on your plan." };
  if (entry.kind === "recipe" && entry.status === "planned") {
    return { error: "Cook that dish before eating it." };
  }
  if (entry.status !== "planned" && entry.status !== "cooked") {
    return { error: "That meal is already done." };
  }
  if (entry.kind === "leftover" && entry.leftoverId === null) {
    return { error: "That dish hasn't been cooked yet, so there are no leftovers to eat." };
  }

  await db.transaction(async (tx) => {
    let batchId = entry.leftoverId;
    let eaten = 1;

    if (entry.kind === "recipe") {
      // A cooked recipe is one dinner, regardless of how many portions it made.
      const [batch] = entry.cookEventId
        ? await tx
            .select({ id: leftovers.id })
            .from(leftovers)
            .where(and(eq(leftovers.cookEventId, entry.cookEventId), eq(leftovers.userId, user.id)))
            .limit(1)
        : [];
      batchId = batch?.id ?? null;
      eaten = Math.min(1, entry.portions);
    } else {
      eaten = entry.portions;
    }

    await tx
      .update(mealPlanEntries)
      .set({ status: "eaten" })
      .where(eq(mealPlanEntries.id, entry.id));

    if (batchId === null) return;

    const [batch] = await tx
      .select({ portions: leftovers.portions })
      .from(leftovers)
      .where(and(eq(leftovers.id, batchId), eq(leftovers.userId, user.id)))
      .limit(1);
    if (!batch) return;

    const remaining = Math.max(0, batch.portions - Math.min(eaten, batch.portions));
    await tx
      .update(leftovers)
      .set({ portions: remaining, status: leftoverStatusForPortions(remaining) })
      .where(eq(leftovers.id, batchId));
  });

  revalidatePath(`/plan/${entry.week}`);
  revalidatePath("/plan");

  return { message: "Eaten. Nothing came out of the pantry." };
}
