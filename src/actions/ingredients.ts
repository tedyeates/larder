"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import {
  categories,
  ingredients,
  recipeIngredients,
  recipes,
  shoppingItems,
  shoppingLists,
  stockEntries,
} from "@/db/schema";
import {
  assertUnitCode,
  convertBetweenIngredients,
  isUnitCode,
  toBase,
  type UnitCode,
} from "@/domain/units";
import { auth } from "@/lib/auth/server";
import { ensureCategory } from "@/lib/categories";
import { slugify } from "@/lib/slug";
import { getOrCreateAppUser } from "@/lib/users";

const input = z.object({
  name: z.string().trim().min(1).max(80),
  category: z.string().trim().max(40).optional(),
  stockUnit: z.string().min(1).max(16),
  gramsPerUnit: z.coerce.number().positive().max(100_000).optional(),
});

export interface CreatedIngredient {
  readonly id: string;
  readonly name: string;
  readonly stockUnit: UnitCode;
  readonly category: string;
  readonly categoryId: string;
  readonly aliases: string[];
  readonly gramsPer?: Partial<Record<UnitCode, number>>;
  readonly defaultBuySize: number | null;
  readonly defaultBuyUnit: string | null;
  readonly lastBuySize: number | null;
  readonly lastBuyUnit: string | null;
}

export interface UpdateUnitResult {
  readonly error?: string;
  readonly message?: string;
}

const categoryChangeInput = z.object({
  ingredientId: z.uuid(),
  category: z.string().trim().min(1).max(40),
});

export interface UpdateCategoryResult {
  readonly error?: string;
  readonly message?: string;
}

/** Move an ingredient into an existing or newly named category. */
export async function updateIngredientCategory(raw: unknown): Promise<UpdateCategoryResult> {
  const parsed = categoryChangeInput.safeParse(raw);
  if (!parsed.success) return { error: "Give the category a name." };

  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  const [ingredient] = await db
    .select({ id: ingredients.id })
    .from(ingredients)
    .where(and(eq(ingredients.id, parsed.data.ingredientId), eq(ingredients.userId, user.id)))
    .limit(1);
  if (!ingredient) return { error: "That ingredient isn't yours." };

  const category = await ensureCategory(user.id, parsed.data.category);
  await db
    .update(ingredients)
    .set({ categoryId: category.id })
    .where(eq(ingredients.id, ingredient.id));

  revalidatePath("/pantry");
  return { message: `Moved to ${category.name}.` };
}

const unitChangeInput = z.object({
  ingredientId: z.uuid(),
  stockUnit: z.string().min(1).max(16),
  /** Grams per one of the new unit, when the units need a bridge. */
  gramsPerUnit: z.coerce.number().positive().max(100_000).optional(),
  /**
   * Extra gram weights, e.g. `{ cup: 120, tbsp: 8 }`. Null clears a weight.
   * These are what let a gram-stocked ingredient be measured in cups or spoons.
   */
  hints: z
    .record(z.string().min(1).max(16), z.union([z.number().positive().max(100_000), z.null()]))
    .optional(),
});

/**
 * Change how an ingredient is counted, converting every existing ledger row so
 * the stock means the same amount of food afterwards. Cross-family changes need
 * a gram weight; without one we refuse rather than silently corrupt stock.
 */
export async function updateIngredientUnit(raw: unknown): Promise<UpdateUnitResult> {
  const parsed = unitChangeInput.safeParse(raw);
  if (!parsed.success) return { error: "Choose a unit first." };

  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  const [ingredient] = await db
    .select()
    .from(ingredients)
    .where(and(eq(ingredients.id, parsed.data.ingredientId), eq(ingredients.userId, user.id)))
    .limit(1);
  if (!ingredient) return { error: "That ingredient isn't yours." };

  let newUnit: UnitCode;
  try {
    newUnit = assertUnitCode(parsed.data.stockUnit);
  } catch {
    return { error: `Unknown unit: ${parsed.data.stockUnit}` };
  }

  const gramsPer: Record<string, number> = { ...(ingredient.gramsPer ?? {}) };
  if (parsed.data.gramsPerUnit !== undefined) {
    gramsPer[newUnit] = parsed.data.gramsPerUnit;
  }
  for (const [unit, grams] of Object.entries(parsed.data.hints ?? {})) {
    if (!isUnitCode(unit)) return { error: `Unknown unit: ${unit}` };
    if (grams === null) {
      delete gramsPer[unit];
    } else {
      gramsPer[unit] = grams;
    }
  }

  const from = {
    id: ingredient.id,
    name: ingredient.name,
    stockUnit: ingredient.stockUnit as UnitCode,
    gramsPer: ingredient.gramsPer ?? undefined,
  };
  const to = {
    id: ingredient.id,
    name: ingredient.name,
    stockUnit: newUnit,
    gramsPer,
  };

  if (ingredient.stockUnit === newUnit) {
    await db.update(ingredients).set({ gramsPer }).where(eq(ingredients.id, ingredient.id));
    revalidatePath("/pantry");
    return { message: `Updated the conversion for ${ingredient.name}.` };
  }

  const lots = await db
    .select({ id: stockEntries.id, quantity: stockEntries.quantity })
    .from(stockEntries)
    .where(eq(stockEntries.ingredientId, ingredient.id));

  let conversions: { id: string; quantity: number }[];
  try {
    conversions = lots.map((lot) => ({
      id: lot.id,
      quantity: convertBetweenIngredients(lot.quantity, from, to),
    }));
  } catch {
    return {
      error: `I can't convert ${ingredient.stockUnit} to ${newUnit} without a weight. Add the recipe weights for ${ingredient.name} first.`,
    };
  }

  await db.transaction(async (tx) => {
    for (const row of conversions) {
      await tx
        .update(stockEntries)
        .set({ quantity: row.quantity, unitAsEntered: null, quantityAsEntered: null })
        .where(eq(stockEntries.id, row.id));
    }
    await tx
      .update(ingredients)
      .set({ stockUnit: newUnit, gramsPer })
      .where(eq(ingredients.id, ingredient.id));
  });

  revalidatePath("/pantry");
  return { message: `${ingredient.name} is now counted in ${newUnit}.` };
}

const buySizeInput = z.object({
  ingredientId: z.uuid(),
  /** Null clears the buy size. */
  size: z.coerce.number().positive().max(100_000).nullable(),
  unit: z.string().min(1).max(16).nullable(),
});

export interface BuySizeResult {
  readonly error?: string;
  readonly message?: string;
}

/**
 * Store the pack you normally buy. Generation rounds a shortfall up to this
 * size; the ledger is untouched.
 */
export async function updateIngredientBuySize(raw: unknown): Promise<BuySizeResult> {
  const parsed = buySizeInput.safeParse(raw);
  if (!parsed.success) return { error: "Give the pack a size above zero." };

  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  const [ingredient] = await db
    .select()
    .from(ingredients)
    .where(and(eq(ingredients.id, parsed.data.ingredientId), eq(ingredients.userId, user.id)))
    .limit(1);
  if (!ingredient) return { error: "That ingredient isn't yours." };

  if (parsed.data.size === null) {
    await db
      .update(ingredients)
      .set({ defaultBuySize: null, defaultBuyUnit: null })
      .where(eq(ingredients.id, ingredient.id));
    revalidatePath("/pantry");
    return { message: `No default pack for ${ingredient.name}.` };
  }

  const unit = parsed.data.unit ?? ingredient.stockUnit;
  if (!isUnitCode(unit)) return { error: `Unknown unit: ${unit}` };

  try {
    toBase(parsed.data.size, unit, {
      id: ingredient.id,
      name: ingredient.name,
      stockUnit: ingredient.stockUnit as UnitCode,
      gramsPer: ingredient.gramsPer ?? undefined,
    });
  } catch {
    return {
      error: `${ingredient.name}: ${unit} can't be converted to ${ingredient.stockUnit}. Pick a unit that fits.`,
    };
  }

  await db
    .update(ingredients)
    .set({ defaultBuySize: parsed.data.size, defaultBuyUnit: unit })
    .where(eq(ingredients.id, ingredient.id));

  revalidatePath("/pantry");
  revalidatePath("/shop");
  return { message: `${ingredient.name} is bought in ${parsed.data.size} ${unit} packs.` };
}

const mergeInput = z.object({
  sourceId: z.uuid(),
  targetId: z.uuid(),
});

export interface MergeIngredientsResult {
  readonly error?: string;
  readonly message?: string;
}

/**
 * Fold one ingredient into another: stock, recipe lines and shopping items move
 * to the target, the source's name becomes an alias, and only then is the
 * source row deleted. Quantities are converted when the stock units differ, so
 * merging never silently changes how much food is on hand.
 */
export async function mergeIngredients(raw: unknown): Promise<MergeIngredientsResult> {
  const parsed = mergeInput.safeParse(raw);
  if (!parsed.success) return { error: "Pick two ingredients to merge." };
  if (parsed.data.sourceId === parsed.data.targetId) {
    return { error: "Pick two different ingredients." };
  }

  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  const owned = await db.select().from(ingredients).where(eq(ingredients.userId, user.id));
  const source = owned.find((item) => item.id === parsed.data.sourceId);
  const target = owned.find((item) => item.id === parsed.data.targetId);
  if (!source || !target) return { error: "Those ingredients aren't yours." };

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
      return {
        error: `I can't convert ${source.stockUnit} to ${target.stockUnit} without a weight. Add the recipe weights first.`,
      };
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
      return {
        error: `A recipe line measures ${source.name} in ${line.unit}, which can't convert to ${target.name}'s ${target.stockUnit}.`,
      };
    }
  }

  const items = await db
    .select({
      id: shoppingItems.id,
      quantity: shoppingItems.quantity,
      unit: shoppingItems.unit,
    })
    .from(shoppingItems)
    .innerJoin(shoppingLists, eq(shoppingItems.listId, shoppingLists.id))
    .where(and(eq(shoppingItems.ingredientId, source.id), eq(shoppingLists.userId, user.id)));

  for (const item of items) {
    if (item.quantity === null || item.unit === null || !isUnitCode(item.unit)) continue;
    try {
      toBase(item.quantity, item.unit, to);
    } catch {
      return {
        error: `A shopping item measures ${source.name} in ${item.unit}, which can't convert to ${target.name}'s ${target.stockUnit}.`,
      };
    }
  }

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

  revalidatePath("/pantry");
  revalidatePath("/shop");
  revalidatePath("/recipes");

  const moved = lots.length + lines.length + items.length;
  return {
    message: `Merged ${source.name} into ${target.name} (${moved} reference(s) moved).`,
  };
}

export interface CreateIngredientResult {
  readonly error?: string;
  readonly ingredient?: CreatedIngredient;
}

/**
 * Create a catalogue ingredient inline. Idempotent by slug: if you type a name
 * you already have, you get the existing row back rather than a duplicate.
 */
export async function createIngredient(raw: unknown): Promise<CreateIngredientResult> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) return { error: "Give the ingredient a name and a unit." };

  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });

  let stockUnit: UnitCode;
  try {
    stockUnit = assertUnitCode(parsed.data.stockUnit);
  } catch {
    return { error: `Unknown unit: ${parsed.data.stockUnit}` };
  }

  const db = getDb();
  const slug = slugify(parsed.data.name);
  if (slug === "") return { error: "That name has no letters or numbers." };

  const [existing] = await db
    .select()
    .from(ingredients)
    .where(and(eq(ingredients.userId, user.id), eq(ingredients.slug, slug)))
    .limit(1);

  if (existing) {
    const [existingCategory] = await db
      .select({ name: categories.name })
      .from(categories)
      .where(eq(categories.id, existing.categoryId))
      .limit(1);
    return {
      ingredient: {
        id: existing.id,
        name: existing.name,
        stockUnit: existing.stockUnit as UnitCode,
        category: existingCategory?.name ?? "Other",
        categoryId: existing.categoryId,
        aliases: existing.aliases,
        gramsPer: (existing.gramsPer as Partial<Record<UnitCode, number>> | null) ?? undefined,
        defaultBuySize: existing.defaultBuySize,
        defaultBuyUnit: existing.defaultBuyUnit,
        lastBuySize: null,
        lastBuyUnit: null,
      },
    };
  }

  const category = await ensureCategory(user.id, parsed.data.category?.trim() || "Other");

  // A per-piece weight is optional, but a counted item stocked in grams is
  // useless without one, so capture it when the user supplies it.
  const gramsPer =
    parsed.data.gramsPerUnit !== undefined && stockUnit === "each"
      ? { each: parsed.data.gramsPerUnit }
      : null;
  const shelfLife =
    category.slug === "frozen"
      ? 180
      : category.slug === "tins" || category.slug === "dry"
        ? 730
        : 7;

  const [created] = await db
    .insert(ingredients)
    .values({
      userId: user.id,
      name: parsed.data.name,
      slug,
      categoryId: category.id,
      stockUnit,
      gramsPer,
      shelfLifeDays: shelfLife,
    })
    .returning();

  if (!created) return { error: "Could not create that ingredient." };

  revalidatePath("/pantry");

  return {
    ingredient: {
      id: created.id,
      name: created.name,
      stockUnit: created.stockUnit as UnitCode,
      category: category.name,
      categoryId: category.id,
      aliases: created.aliases,
      gramsPer: (created.gramsPer as Partial<Record<UnitCode, number>> | null) ?? undefined,
      defaultBuySize: created.defaultBuySize,
      defaultBuyUnit: created.defaultBuyUnit,
      lastBuySize: null,
      lastBuyUnit: null,
    },
  };
}
