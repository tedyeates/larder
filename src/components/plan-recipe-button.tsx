"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addRecipeToPlan } from "@/actions/plan";
import type { AddTarget } from "@/lib/plan";

/**
 * Add this recipe to today's first free slot in one tap. The sheet on the plan
 * tab is still there for other days; this is the common case.
 */
export function PlanRecipeButton({
  recipeId,
  servings,
  target,
}: {
  recipeId: string;
  servings: number;
  target: AddTarget;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [added, setAdded] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  function plan() {
    startTransition(async () => {
      const result = await addRecipeToPlan({
        week: target.week,
        day: target.day,
        slot: target.slot,
        recipeId,
        portions: servings,
      });
      setMessage(result.error ?? result.message ?? null);
      setAdded(result.error === undefined);
      if (!result.error) router.refresh();
    });
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={plan}
        disabled={pending}
        className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm text-neutral-600 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300"
      >
        {pending ? "Adding…" : added ? "Planned" : "Plan today"}
      </button>
      {message !== null && <span className="text-xs text-neutral-500">{message}</span>}
    </div>
  );
}
