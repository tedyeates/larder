"use client";

import { ShoppingBasket } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { addRecipeToShoppingList } from "@/actions/shop";

/** One tap: the recipe's missing ingredients, scaled to the portions on screen. */
export function AddRecipeToShopButton({
  recipeId,
  portions,
}: {
  recipeId: string;
  portions: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function add() {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      const result = await addRecipeToShoppingList({ recipeId, portions });
      if (result.error) {
        setError(result.error);
        return;
      }
      setMessage(result.message ?? "Added to the shopping list.");
      router.refresh();
    });
  }

  return (
    <div className="flex max-w-56 flex-col items-end gap-1">
      <button
        type="button"
        onClick={add}
        disabled={pending}
        className="flex items-center gap-1.5 rounded-lg border border-neutral-300 px-3 py-1.5 text-sm text-neutral-600 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300"
      >
        <ShoppingBasket size={15} />
        {pending ? "Adding…" : "Add to list"}
      </button>
      {error !== null && (
        <p role="alert" className="text-right text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      {message !== null && error === null && (
        <p role="status" className="text-right text-xs text-neutral-500">
          {message}
        </p>
      )}
    </div>
  );
}
