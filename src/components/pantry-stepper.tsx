"use client";

import { Minus, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { adjustStock, undoStockEntry } from "@/actions/stock";
import { defaultPantryStep, pantryStepOptions } from "@/domain/pantry-step";
import { baseUnitFor, formatQuantity, type IngredientUnits, type UnitCode } from "@/domain/units";
import type { PantryRow } from "@/lib/pantry";
import { useToast } from "./toast";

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
  const { showToast } = useToast();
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
      if (result.error) {
        setMessage(result.error);
        return;
      }

      const entryId = result.entryId;
      router.refresh();

      if (direction === "add" && entryId !== undefined) {
        setMessage(null);
        showToast({
          message: result.message ?? "Added to pantry.",
          undo: async () => {
            await undoStockEntry(entryId);
            router.refresh();
          },
        });
        return;
      }

      setMessage(result.message ?? null);
    });
  }

  const label = formatQuantity(step, units);
  const outOfStock = row.status === "Out";

  return (
    <div
      className="flex flex-col items-end gap-1"
      // Keep taps on the stepper from starting the row's swipe gesture.
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="flex items-stretch">
        <div className="flex flex-col overflow-hidden rounded-l-lg border border-neutral-300 dark:border-neutral-700">
          <button
            type="button"
            aria-label={`Add ${label} of ${row.name}`}
            onClick={() => move("add")}
            disabled={pending}
            className="grid h-7 w-9 place-items-center border-b border-neutral-300 text-neutral-700 disabled:opacity-40 dark:border-neutral-700 dark:text-neutral-300"
          >
            <Plus size={13} />
          </button>
          <button
            type="button"
            aria-label={`Use ${label} of ${row.name}`}
            onClick={() => move("use")}
            disabled={pending || outOfStock}
            className="grid h-7 w-9 place-items-center text-neutral-700 disabled:opacity-40 dark:text-neutral-300"
          >
            <Minus size={13} />
          </button>
        </div>

        <label className="relative flex w-10 flex-col items-center justify-center rounded-r-lg border border-l-0 border-neutral-300 px-0.5 text-center dark:border-neutral-700">
          <select
            aria-label={`Step size for ${row.name}`}
            title="Change the add / use step"
            value={step}
            onChange={(event) => choose(Number(event.target.value))}
            disabled={pending}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          >
            {allOptions.map((option) => (
              <option key={option} value={option}>
                {formatQuantity(option, units)}
              </option>
            ))}
          </select>
          <span className="pointer-events-none text-[10px] leading-tight font-medium tabular-nums">
            {label}
          </span>
          <span className="pointer-events-none text-[9px] leading-tight text-neutral-500">
            step
          </span>
        </label>
      </div>
      {message !== null && (
        <span role="status" className="max-w-48 text-right text-[11px] text-neutral-500">
          {message}
        </span>
      )}
    </div>
  );
}
