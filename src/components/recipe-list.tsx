"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addRecipeToPlan } from "@/actions/plan";
import type { AddTarget } from "@/lib/plan";

export interface RecipeListItem {
  readonly id: string;
  readonly title: string;
  readonly servings: number;
}

const DAY_LABEL = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

/**
 * The recipe library as a place to act, not just browse: "Cook" opens cook mode
 * and "Plan" drops the dish into today's first free slot without a detour.
 */
export function RecipeList({
  recipes,
  target,
}: {
  recipes: readonly RecipeListItem[];
  target: AddTarget;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [planningId, setPlanningId] = useState<string | null>(null);

  const dayLabel = DAY_LABEL.format(new Date(`${target.day}T00:00:00Z`));

  function plan(recipe: RecipeListItem) {
    setPlanningId(recipe.id);
    startTransition(async () => {
      const result = await addRecipeToPlan({
        week: target.week,
        day: target.day,
        slot: target.slot,
        recipeId: recipe.id,
        portions: recipe.servings,
      });
      setMessage(result.error ?? result.message ?? null);
      setPlanningId(null);
      if (!result.error) router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-neutral-500">
        Plan adds to {dayLabel} · <span className="capitalize">{target.slot}</span>
      </p>

      {message !== null && (
        <p className="rounded-lg bg-neutral-100 px-3 py-2 text-sm dark:bg-neutral-900">{message}</p>
      )}

      <ul className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
        {recipes.map((recipe) => (
          <li key={recipe.id} className="px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Link
                  href={`/recipes/${recipe.id}`}
                  className="block truncate text-sm font-medium underline-offset-4 hover:underline"
                >
                  {recipe.title}
                </Link>
                <p className="text-xs text-neutral-500">{recipe.servings} servings</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Link
                  href={`/recipes/${recipe.id}?cook=1`}
                  className="rounded-lg border border-neutral-300 px-2.5 py-1 text-xs text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
                >
                  Cook
                </Link>
                <button
                  type="button"
                  onClick={() => plan(recipe)}
                  disabled={pending}
                  className="rounded-lg bg-neutral-900 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
                >
                  {pending && planningId === recipe.id ? "Adding…" : "Plan"}
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
