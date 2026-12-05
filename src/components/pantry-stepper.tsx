"use client";

import { Minus, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { adjustStock } from "@/actions/stock";
import { defaultPantryStep, pantryStepOptions } from "@/domain/pantry-step";
import { baseUnitFor, formatQuantity, type IngredientUnits, type UnitCode } from "@/domain/units";
import type { PantryRow } from "@/lib/pantry";

function unitsFor(row: PantryRow): IngredientUnits {
  return {
    id: row.id,
    name: row.name,
    stockUnit: row.stockUnit as UnitCode,
    gramsPer: row.gramsPer,
  };
}

function storageKey(row: PantryRow): string {
  return `larder:pantry-step:${row.id}`;
}

/**
 * One-tap stock moves. The step is in the ingredient's base unit (g, ml, or the
 * count unit) and starts at 10 g / 10 ml / 1 each; the middle select makes it
 * editable. The choice is remembered per ingredient in this browser.
 */
export function PantryStepper({ row }: { row: PantryRow }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [step, setStep] = useState(() => defaultPantryStep(row.stockUnit));
  const [message, setMessage] = useState<string | null>(null);
  const units = unitsFor(row);
  const base = baseUnitFor(row.stockUnit);
  const options = pantryStepOptions(row.stockUnit);
  const allOptions = options.includes(step) ? options : [...options, step].sort((a, b) => a - b);

  useEffect(() => {
    const stored = window.localStorage.getItem(storageKey(row));
    const value = stored === null ? Number.NaN : Number(stored);
    if (Number.isFinite(value) && value > 0) setStep(value);
  }, [row]);

  function choose(next: number) {
    setStep(next);
    window.localStorage.setItem(storageKey(row), String(next));
  }

  function move(direction: "add" | "use") {
    startTransition(async () => {
      const data = new FormData();
      data.set("ingredientId", row.id);
      data.set("amount", String(step));
      data.set("unit", base);
      data.set("mode", direction);
      const result = await adjustStock(data);
      setMessage(result.error ?? result.message ?? null);
      if (!result.error) router.refresh();
    });
  }

  const label = formatQuantity(step, units);
  const outOfStock = row.onHand <= 0;

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label={`Use ${label} of ${row.name}`}
          onClick={() => move("use")}
          disabled={pending || outOfStock}
          className="grid h-8 w-8 place-items-center rounded-full border border-neutral-300 text-neutral-700 disabled:opacity-40 dark:border-neutral-700 dark:text-neutral-300"
        >
          <Minus size={14} />
        </button>
        <select
          aria-label={`Step size for ${row.name}`}
          value={step}
          onChange={(event) => choose(Number(event.target.value))}
          disabled={pending}
          className="h-8 rounded-full border border-neutral-300 bg-transparent px-2 text-xs tabular-nums dark:border-neutral-700 dark:bg-neutral-950"
        >
          {allOptions.map((option) => (
            <option key={option} value={option}>
              {formatQuantity(option, units)}
            </option>
          ))}
        </select>
        <button
          type="button"
          aria-label={`Add ${label} of ${row.name}`}
          onClick={() => move("add")}
          disabled={pending}
          className="grid h-8 w-8 place-items-center rounded-full border border-neutral-300 text-neutral-700 disabled:opacity-40 dark:border-neutral-700 dark:text-neutral-300"
        >
          <Plus size={14} />
        </button>
      </div>
      {message !== null && (
        <span role="status" className="max-w-48 text-right text-[11px] text-neutral-500">
          {message}
        </span>
      )}
    </div>
  );
}
