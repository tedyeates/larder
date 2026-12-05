"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { cookEvents, ingredients, mealPlanEntries, recipeIngredients, recipes } from "@/db/schema";
import { assertUnitCode, toBase, type UnitCode } from "@/domain/units";
import { auth } from "@/lib/auth/server";
import { getOrCreateAppUser } from "@/lib/users";

const lineInput = z.object({
  ingredientId: z.uuid(),
  quantity: z.coerce.number().positive().max(1_000_000),
  unit: z.string().min(1).max(16),
});

const recipeInput = z.object({
  title: z.string().trim().min(1).max(120),
  servings: z.coerce.number().int().min(1).max(24),
  steps: z.string().max(8000).optional(),
  aiNotes: z.string().max(4000).optional(),
  lines: z.string().min(2),
});

export interface CreateRecipeResult {
  readonly error?: string;
  readonly recipeId?: string;
}

export interface UpdateRecipeResult {
  readonly error?: string;
  readonly recipeId?: string;
}

export interface DeleteRecipeResult {
  readonly error?: string;
  readonly deleted?: boolean;
}

const suggestionInput = z.object({
  recipeId: z.uuid(),
  title: z.string().trim().min(1).max(120).optional(),
  servings: z.coerce.number().int().min(1).max(24).optional(),
  steps: z.array(z.string().trim().min(1).max(8000)).max(60).optional(),
  aiNotes: z.string().max(4000).nullable().optional(),
});

export interface ApplySuggestionResult {
  readonly error?: string;
  readonly message?: string;
}

/**
 * Apply a cook-mode assistant's proposed edit. Only the recipe header and method
 * are writable here: ingredient lines stay behind the catalogue/unit checks in
 * the recipe form, so a chat cannot quietly change what the ledger deducts.
 */
export async function applyRecipeSuggestion(raw: unknown): Promise<ApplySuggestionResult> {
  const parsed = suggestionInput.safeParse(raw);
  if (!parsed.success) return { error: "That suggested change doesn't look right." };

  if (
    parsed.data.title === undefined &&
    parsed.data.servings === undefined &&
    parsed.data.steps === undefined &&
    parsed.data.aiNotes === undefined
  ) {
    return { error: "There is nothing to apply." };
  }

  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  const [recipe] = await db
    .select({ id: recipes.id })
    .from(recipes)
    .where(and(eq(recipes.id, parsed.data.recipeId), eq(recipes.userId, user.id)))
    .limit(1);
  if (!recipe) return { error: "That recipe isn't yours." };

  await db
    .update(recipes)
    .set({
      ...(parsed.data.title === undefined ? {} : { title: parsed.data.title }),
      ...(parsed.data.servings === undefined ? {} : { servings: parsed.data.servings }),
      ...(parsed.data.steps === undefined
        ? {}
        : { steps: parsed.data.steps.map((text) => ({ text })) }),
      ...(parsed.data.aiNotes === undefined
        ? {}
        : { aiNotes: parsed.data.aiNotes?.trim() || null }),
    })
    .where(eq(recipes.id, recipe.id));

  revalidatePath("/recipes");
  revalidatePath(`/recipes/${recipe.id}`);
  revalidatePath("/plan");

  return { message: "Recipe updated." };
}

/**
 * Delete a recipe. Current plan entries that reference it are removed; cook
 * history is kept by detaching the foreign key (the title is stored on the cook
 * event), so the record of what you cooked survives.
 */
export async function deleteRecipe(recipeId: string): Promise<DeleteRecipeResult> {
  const parsed = z.uuid().safeParse(recipeId);
  if (!parsed.success) return { error: "That recipe id doesn't look right." };

  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const appUser = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  const [recipe] = await db
    .select({ id: recipes.id, title: recipes.title })
    .from(recipes)
    .where(and(eq(recipes.id, parsed.data), eq(recipes.userId, appUser.id)))
    .limit(1);
  if (!recipe) return { error: "That recipe isn't yours." };

  await db.transaction(async (tx) => {
    // Clear it from the plan (planned, cooked, or otherwise) — the recipe is gone.
    await tx.delete(mealPlanEntries).where(eq(mealPlanEntries.recipeId, recipe.id));

    // Detach history, keeping the name that was copied onto the cook event.
    await tx
      .update(cookEvents)
      .set({ recipeId: null, recipeLabel: recipe.title })
      .where(eq(cookEvents.recipeId, recipe.id));

    await tx.delete(recipes).where(eq(recipes.id, recipe.id));
  });

  revalidatePath("/recipes");
  revalidatePath("/plan");
  return { deleted: true };
}

/** Replace a recipe's header and ingredient lines in one transaction. */
export async function updateRecipe(formData: FormData): Promise<UpdateRecipeResult> {
  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const parsed = recipeInput.extend({ recipeId: z.uuid() }).safeParse({
    recipeId: formData.get("recipeId"),
    title: formData.get("title"),
    servings: formData.get("servings"),
    steps: formData.get("steps") ?? undefined,
    aiNotes: formData.get("aiNotes") ?? undefined,
    lines: formData.get("lines"),
  });
  if (!parsed.success) return { error: "A recipe needs a title, servings, and ingredients." };

  let rawLines: unknown;
  try {
    rawLines = JSON.parse(parsed.data.lines);
  } catch {
    return { error: "The ingredient rows could not be read." };
  }

  const lines = z.array(lineInput).min(1).max(60).safeParse(rawLines);
  if (!lines.success) return { error: "Every ingredient needs an amount and a unit." };

  const appUser = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  const [existing] = await db
    .select({ id: recipes.id })
    .from(recipes)
    .where(and(eq(recipes.id, parsed.data.recipeId), eq(recipes.userId, appUser.id)))
    .limit(1);
  if (!existing) return { error: "That recipe isn't yours." };

  const ids = [...new Set(lines.data.map((line) => line.ingredientId))];
  const catalogue = await db
    .select()
    .from(ingredients)
    .where(and(eq(ingredients.userId, appUser.id), inArray(ingredients.id, ids)));
  const byId = new Map(catalogue.map((item) => [item.id, item]));
  if (byId.size !== ids.length)
    return { error: "One of those ingredients isn't in your catalogue." };

  for (const line of lines.data) {
    const item = byId.get(line.ingredientId);
    if (!item) return { error: "One of those ingredients isn't in your catalogue." };
    try {
      toBase(line.quantity, assertUnitCode(line.unit), {
        id: item.id,
        name: item.name,
        stockUnit: item.stockUnit as UnitCode,
        gramsPer: item.gramsPer ?? undefined,
      });
    } catch {
      return {
        error: `${item.name}: ${line.unit} can't be converted to ${item.stockUnit}. Set grams per ${line.unit} for ${item.name} in the pantry.`,
      };
    }
  }

  const steps = (parsed.data.steps ?? "")
    .split("\n")
    .map((step) => step.trim())
    .filter((step) => step.length > 0)
    .map((text) => ({ text }));

  await db.transaction(async (tx) => {
    await tx
      .update(recipes)
      .set({
        title: parsed.data.title,
        servings: parsed.data.servings,
        steps,
        aiNotes: parsed.data.aiNotes?.trim() || null,
      })
      .where(eq(recipes.id, existing.id));

    await tx.delete(recipeIngredients).where(eq(recipeIngredients.recipeId, existing.id));

    await tx.insert(recipeIngredients).values(
      lines.data.map((line, index) => {
        const item = byId.get(line.ingredientId);
        if (!item) throw new Error("Ingredient disappeared");
        return {
          recipeId: existing.id,
          ingredientId: item.id,
          rawText: `${line.quantity} ${line.unit} ${item.name}`,
          quantity: line.quantity,
          unit: line.unit,
          sortOrder: index,
          parseStatus: "ok",
        };
      }),
    );
  });

  revalidatePath("/recipes");
  revalidatePath(`/recipes/${existing.id}`);
  return { recipeId: existing.id };
}

export async function createRecipe(formData: FormData): Promise<CreateRecipeResult> {
  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const parsed = recipeInput.safeParse({
    title: formData.get("title"),
    servings: formData.get("servings"),
    steps: formData.get("steps") ?? undefined,
    aiNotes: formData.get("aiNotes") ?? undefined,
    lines: formData.get("lines"),
  });
  if (!parsed.success) return { error: "A recipe needs a title, servings, and ingredients." };

  let rawLines: unknown;
  try {
    rawLines = JSON.parse(parsed.data.lines);
  } catch {
    return { error: "The ingredient rows could not be read." };
  }

  const lines = z.array(lineInput).min(1).max(60).safeParse(rawLines);
  if (!lines.success) return { error: "Every ingredient needs an amount and a unit." };

  const appUser = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  const ids = [...new Set(lines.data.map((line) => line.ingredientId))];
  const catalogue = await db
    .select()
    .from(ingredients)
    .where(and(eq(ingredients.userId, appUser.id), inArray(ingredients.id, ids)));
  const byId = new Map(catalogue.map((item) => [item.id, item]));
  if (byId.size !== ids.length)
    return { error: "One of those ingredients isn't in your catalogue." };

  // Prove every line can be converted before anything is written.
  for (const line of lines.data) {
    const item = byId.get(line.ingredientId);
    if (!item) return { error: "One of those ingredients isn't in your catalogue." };
    try {
      toBase(line.quantity, assertUnitCode(line.unit), {
        id: item.id,
        name: item.name,
        stockUnit: item.stockUnit as UnitCode,
        gramsPer: item.gramsPer ?? undefined,
      });
    } catch {
      return {
        error: `${item.name}: ${line.unit} can't be converted to ${item.stockUnit}. Set grams per ${line.unit} for ${item.name} in the pantry.`,
      };
    }
  }

  const steps = (parsed.data.steps ?? "")
    .split("\n")
    .map((step) => step.trim())
    .filter((step) => step.length > 0)
    .map((text) => ({ text }));

  const recipeId = await db.transaction(async (tx) => {
    const [recipe] = await tx
      .insert(recipes)
      .values({
        userId: appUser.id,
        title: parsed.data.title,
        servings: parsed.data.servings,
        steps,
        aiNotes: parsed.data.aiNotes?.trim() || null,
        createdBy: "manual",
      })
      .returning({ id: recipes.id });
    if (!recipe) throw new Error("Could not create the recipe");

    await tx.insert(recipeIngredients).values(
      lines.data.map((line, index) => {
        const item = byId.get(line.ingredientId);
        if (!item) throw new Error("Ingredient disappeared");
        return {
          recipeId: recipe.id,
          ingredientId: item.id,
          rawText: `${line.quantity} ${line.unit} ${item.name}`,
          quantity: line.quantity,
          unit: line.unit,
          sortOrder: index,
          parseStatus: "ok",
        };
      }),
    );
    return recipe.id;
  });

  revalidatePath("/recipes");
  return { recipeId };
}
