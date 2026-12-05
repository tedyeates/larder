"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { clearPlanSubstitutions, setPlanSubstitution } from "@/actions/plan";
import type { IngredientOption, PlanEntryView, SwapLine } from "@/lib/plan";

interface SwapGroup {
  readonly ingredientId: string;
  readonly name: string;
  readonly lines: readonly SwapLine[];
}

function groupLines(lines: readonly SwapLine[]): SwapGroup[] {
  const groups = new Map<string, SwapGroup>();
  for (const line of lines) {
    const existing = groups.get(line.ingredientId);
    if (existing) {
      groups.set(line.ingredientId, { ...existing, lines: [...existing.lines, line] });
    } else {
      groups.set(line.ingredientId, {
        ingredientId: line.ingredientId,
        name: line.ingredientName,
        lines: [line],
      });
    }
  }
  return [...groups.values()];
}

/**
 * "Vegetable oil → olive oil, just for this meal." The recipe stays canonical;
 * the substitute is stored against the plan entry and applied when the pantry
 * is checked, the shopping list is generated, and the dish is cooked.
 */
export function SwapSheet({
  entry,
  lines,
  ingredients,
  onClose,
}: {
  entry: PlanEntryView;
  lines: readonly SwapLine[];
  ingredients: readonly IngredientOption[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  const recipeLines = lines.filter((line) => line.recipeId === entry.recipeId);
  const groups = groupLines(recipeLines);
  const chosen = new Map(
    entry.substitutions.map((substitution) => [
      substitution.ingredientId,
      substitution.substituteId,
    ]),
  );

  function choose(ingredientId: string, substituteId: string) {
    startTransition(async () => {
      const result = await setPlanSubstitution({
        entryId: entry.id,
        ingredientId,
        substituteId: substituteId === "" ? null : substituteId,
      });
      setMessage(result.error ?? result.message ?? null);
      if (!result.error) router.refresh();
    });
  }

  function clearAll() {
    startTransition(async () => {
      const result = await clearPlanSubstitutions(entry.id);
      setMessage(result.error ?? result.message ?? null);
      if (!result.error) router.refresh();
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:p-6">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Swap ingredients for ${entry.title}`}
        className="max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl sm:pb-5 dark:bg-neutral-950"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">Swap ingredients</h2>
            <p className="text-sm text-neutral-500">{entry.title} · this meal only</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 text-sm text-neutral-500 hover:underline"
          >
            Close
          </button>
        </div>

        {message !== null && (
          <p className="rounded-lg bg-neutral-100 px-3 py-2 text-sm dark:bg-neutral-900">
            {message}
          </p>
        )}

        {groups.length === 0 ? (
          <p className="text-sm text-neutral-500">
            This recipe has no matched ingredients to swap yet.
          </p>
        ) : (
          <ul className="space-y-3">
            {groups.map((group) => {
              const detail = group.lines
                .map((line) =>
                  line.quantity !== null && line.unit !== null
                    ? `${line.quantity} ${line.unit}`
                    : line.label,
                )
                .join(" + ");
              return (
                <li key={group.ingredientId} className="space-y-1">
                  <label className="block text-sm">
                    <span className="font-medium">{group.name}</span>
                    <span className="ml-2 text-xs text-neutral-500">{detail}</span>
                    <select
                      value={chosen.get(group.ingredientId) ?? ""}
                      onChange={(event) => choose(group.ingredientId, event.target.value)}
                      disabled={pending}
                      className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-900"
                    >
                      <option value="">Keep {group.name}</option>
                      {ingredients
                        .filter((ingredient) => ingredient.id !== group.ingredientId)
                        .map((ingredient) => (
                          <option key={ingredient.id} value={ingredient.id}>
                            {ingredient.name} ({ingredient.stockUnit})
                          </option>
                        ))}
                    </select>
                  </label>
                </li>
              );
            })}
          </ul>
        )}

        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-neutral-500">
            Only this planned meal changes; the recipe is untouched.
          </p>
          {entry.substitutions.length > 0 && (
            <button
              type="button"
              onClick={clearAll}
              disabled={pending}
              className="shrink-0 rounded-md border border-neutral-300 px-2.5 py-1.5 text-xs text-neutral-600 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300"
            >
              Clear all
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
