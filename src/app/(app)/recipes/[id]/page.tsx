import { and, eq } from "drizzle-orm";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { AddRecipeToShopButton } from "@/components/add-recipe-to-shop";
import { DeleteRecipeButton } from "@/components/delete-recipe-button";
import { KeepScreenAwake } from "@/components/keep-screen-awake";
import { PlanRecipeButton } from "@/components/plan-recipe-button";
import { RecipeAssistant } from "@/components/recipe-assistant";
import { RecipeCook } from "@/components/recipe-cook";
import { getDb } from "@/db";
import {
  ingredients,
  mealPlanEntries,
  mealPlans,
  planSubstitutions,
  recipeIngredients,
  recipes,
} from "@/db/schema";
import { portionFactor, scaleQuantity } from "@/domain/plan";
import {
  baseUnitFor,
  convertBetweenIngredients,
  type IngredientUnits,
  isUnitCode,
  toBase,
  type UnitCode,
} from "@/domain/units";
import { auth } from "@/lib/auth/server";
import { defaultAddTarget } from "@/lib/plan";
import { getOrCreateAppUser } from "@/lib/users";

export const dynamic = "force-dynamic";

function formatAmount(value: number | null): string {
  if (value === null) return "";
  if (Math.abs(value) >= 100) return String(Math.round(value));
  return String(Math.round(value * 100) / 100);
}

export default async function RecipePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ cook?: string; portions?: string; entry?: string }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const { data: session } = await auth.getSession();
  if (!session?.user) redirect("/auth/sign-in");

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });

  const db = getDb();
  const [recipe] = await db
    .select()
    .from(recipes)
    .where(and(eq(recipes.id, id), eq(recipes.userId, user.id)))
    .limit(1);
  if (!recipe) notFound();

  const parsedEntry = query.entry === undefined ? null : z.uuid().safeParse(query.entry);
  const entryId = parsedEntry?.success ? parsedEntry.data : null;

  const [lines, target, swaps] = await Promise.all([
    db
      .select({
        id: recipeIngredients.id,
        ingredientId: recipeIngredients.ingredientId,
        rawText: recipeIngredients.rawText,
        quantity: recipeIngredients.quantity,
        unit: recipeIngredients.unit,
        ingredientName: ingredients.name,
        stockUnit: ingredients.stockUnit,
        gramsPer: ingredients.gramsPer,
      })
      .from(recipeIngredients)
      .leftJoin(ingredients, eq(recipeIngredients.ingredientId, ingredients.id))
      .where(eq(recipeIngredients.recipeId, recipe.id))
      .orderBy(recipeIngredients.sortOrder),
    defaultAddTarget(user.id),
    entryId === null
      ? Promise.resolve(
          [] as {
            ingredientId: string;
            substituteId: string;
            substituteName: string;
            stockUnit: string;
            gramsPer: Record<string, number> | null;
          }[],
        )
      : db
          .select({
            ingredientId: planSubstitutions.ingredientId,
            substituteId: planSubstitutions.substituteId,
            substituteName: ingredients.name,
            stockUnit: ingredients.stockUnit,
            gramsPer: ingredients.gramsPer,
          })
          .from(planSubstitutions)
          .innerJoin(mealPlanEntries, eq(planSubstitutions.planEntryId, mealPlanEntries.id))
          .innerJoin(mealPlans, eq(mealPlanEntries.planId, mealPlans.id))
          .innerJoin(ingredients, eq(planSubstitutions.substituteId, ingredients.id))
          .where(
            and(
              eq(planSubstitutions.planEntryId, entryId),
              eq(mealPlans.userId, user.id),
              eq(mealPlanEntries.recipeId, recipe.id),
            ),
          ),
  ]);

  const swapsByIngredient = new Map(
    swaps.map((swap) => [
      swap.ingredientId,
      {
        id: swap.substituteId,
        name: swap.substituteName,
        stockUnit: swap.stockUnit as UnitCode,
        gramsPer: (swap.gramsPer as Partial<Record<UnitCode, number>> | null) ?? undefined,
      },
    ]),
  );

  const displayLines = lines.map((line) => {
    const swap = line.ingredientId ? swapsByIngredient.get(line.ingredientId) : undefined;
    const originalName = line.ingredientName ?? line.rawText;
    if (!swap) {
      return {
        id: line.id,
        name: originalName,
        originalName: null,
        swapped: false,
        quantity: line.quantity,
        unit: line.unit,
      };
    }

    let quantity = line.quantity;
    let unit = line.unit;
    if (
      line.quantity !== null &&
      line.unit !== null &&
      isUnitCode(line.unit) &&
      line.stockUnit !== null &&
      isUnitCode(line.stockUnit)
    ) {
      const original: IngredientUnits = {
        id: line.ingredientId ?? "",
        name: line.ingredientName ?? "ingredient",
        stockUnit: line.stockUnit,
        gramsPer: (line.gramsPer as Partial<Record<UnitCode, number>> | null) ?? undefined,
      };
      if (baseUnitFor(original.stockUnit) !== baseUnitFor(swap.stockUnit)) {
        try {
          const base = toBase(line.quantity, line.unit, original);
          quantity = convertBetweenIngredients(base, original, swap);
          unit = baseUnitFor(swap.stockUnit);
        } catch {
          // The swap was validated at planning time; keep the recipe amount as a fallback.
        }
      }
    }

    return {
      id: line.id,
      name: swap.name,
      originalName,
      swapped: true,
      quantity,
      unit,
    };
  });

  const totalMinutes = (recipe.prepMinutes ?? 0) + (recipe.cookMinutes ?? 0);
  const requested = Number(query.portions);
  const portions =
    Number.isFinite(requested) && requested > 0
      ? Math.min(48, Math.max(1, requested))
      : recipe.servings;
  const factor = recipe.servings > 0 ? portionFactor(portions, recipe.servings) : 1;
  const scaled = portions !== recipe.servings;

  return (
    <main className="mx-auto max-w-2xl px-5 pt-8 pb-28 sm:px-6">
      <KeepScreenAwake />
      <Link href="/recipes" className="text-sm text-neutral-500 hover:underline">
        ← Recipes
      </Link>

      <header className="mt-3 mb-6 space-y-2">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <h1 className="text-3xl font-semibold tracking-tight text-balance">{recipe.title}</h1>
          <div className="flex flex-wrap items-start gap-2 sm:shrink-0 sm:justify-end">
            <PlanRecipeButton recipeId={recipe.id} servings={portions} target={target} />
            <AddRecipeToShopButton recipeId={recipe.id} portions={portions} />
            <Link
              href={`/recipes/${recipe.id}/edit`}
              className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
            >
              Edit
            </Link>
            <DeleteRecipeButton recipeId={recipe.id} title={recipe.title} />
          </div>
        </div>
        <p className="text-sm text-neutral-500">
          {scaled ? `Scaled to ${portions} servings` : `${recipe.servings} servings`}
          {scaled ? ` (recipe makes ${recipe.servings})` : ""}
          {totalMinutes > 0 ? ` · ${totalMinutes} min` : ""}
          {recipe.sourceUrl ? " · from a link" : ""}
        </p>
      </header>

      {recipe.aiNotes && (
        <section className="mb-8 rounded-xl border border-dashed border-neutral-300 bg-neutral-50 p-4 dark:border-neutral-700 dark:bg-neutral-900/50">
          <h2 className="mb-1 text-xs font-medium tracking-wide text-neutral-500 uppercase">
            AI note
          </h2>
          <p className="text-sm whitespace-pre-line text-neutral-700 dark:text-neutral-300">
            {recipe.aiNotes}
          </p>
        </section>
      )}

      <section className="mb-8">
        <h2 className="mb-2 text-xs font-medium tracking-wide text-neutral-500 uppercase">
          Ingredients
        </h2>
        {swapsByIngredient.size > 0 && (
          <p className="mb-2 text-xs text-neutral-500">Showing swaps for this planned meal.</p>
        )}
        <ul className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
          {displayLines.map((line) => (
            <li key={line.id} className="px-4 py-2.5 text-sm">
              {line.quantity !== null && line.unit !== null ? (
                <span className="tabular-nums">
                  {formatAmount(scaleQuantity(line.quantity, factor))} {line.unit}
                </span>
              ) : null}
              <span className="ml-2">{line.name}</span>
              {line.swapped && line.originalName !== null && (
                <span className="ml-1 text-xs text-neutral-500">
                  (instead of {line.originalName})
                </span>
              )}
            </li>
          ))}
        </ul>
      </section>

      <RecipeCook
        steps={recipe.steps}
        initialCook={query.cook === "1"}
        recipeServings={recipe.servings}
        initialPortions={portions}
        ingredients={displayLines.map((line) => ({
          label:
            line.swapped && line.originalName !== null
              ? `${line.name} (instead of ${line.originalName})`
              : line.name,
          quantity: line.quantity,
          unit: line.unit,
        }))}
      />

      <RecipeAssistant recipeId={recipe.id} title={recipe.title} />
    </main>
  );
}
