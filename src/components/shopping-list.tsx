"use client";

import { CalendarCheck, Pencil, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";
import {
  addManualItem,
  removeShoppingItem,
  scheduleShoppingItem,
  tickShoppingItem,
  updateShoppingItem,
} from "@/actions/shop";
import { preferredBuyAmount } from "@/domain/buying";
import { baseUnitFor, entryUnits, isUnitCode, type UnitCode } from "@/domain/units";
import type { IngredientOption } from "@/lib/catalogue";
import type { ShoppingRow } from "@/lib/shop";
import { IngredientPicker } from "./ingredient-picker";
import { SwipeActions } from "./swipe-actions";

type OptimisticChange =
  | { kind: "tick"; id: string }
  | { kind: "remove"; id: string }
  | { kind: "edit"; id: string; quantity: number; unit: UnitCode }
  | { kind: "schedule"; id: string; buyOn: string | null }
  | { kind: "add"; row: ShoppingRow };

function amountDisplay(quantity: number, unit: string): string {
  return `${Math.round(quantity * 1000) / 1000} ${unit}`.trim();
}

/** Fold one change into the list so the screen responds before the database does. */
function applyChange(rows: readonly ShoppingRow[], change: OptimisticChange): ShoppingRow[] {
  switch (change.kind) {
    case "tick":
      return rows.map((row) => (row.id === change.id ? { ...row, status: "ticked" } : row));
    case "remove":
      return rows.filter((row) => row.id !== change.id);
    case "edit":
      return rows.map((row) =>
        row.id === change.id
          ? {
              ...row,
              quantity: change.quantity,
              unit: change.unit,
              quantityLocked: true,
              note: null,
              display: amountDisplay(change.quantity, change.unit),
            }
          : row,
      );
    case "schedule":
      return rows.map((row) => (row.id === change.id ? { ...row, buyOn: change.buyOn } : row));
    case "add":
      return [change.row, ...rows];
  }
}

export function ShoppingList({
  rows,
  ingredients,
  week,
  today,
}: {
  rows: readonly ShoppingRow[];
  ingredients: readonly IngredientOption[];
  week: string;
  today: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [visibleRows, applyOptimistic] = useOptimistic(rows, applyChange);
  const [message, setMessage] = useState<string | null>(null);
  const [ingredientId, setIngredientId] = useState("");
  const [catalogue, setCatalogue] = useState<IngredientOption[]>([...ingredients]);
  const [quantity, setQuantity] = useState("");
  const [unit, setUnit] = useState<UnitCode>("g");
  const [buyOn, setBuyOn] = useState("");
  const [editing, setEditing] = useState<{
    id: string;
    quantity: string;
    unit: UnitCode;
    buyOn: string;
  } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  const selected = catalogue.find((item) => item.id === ingredientId);
  const units = selected
    ? [
        ...new Set([
          ...(selected.defaultBuyUnit !== null && isUnitCode(selected.defaultBuyUnit)
            ? [selected.defaultBuyUnit]
            : []),
          ...entryUnits(selected),
        ]),
      ]
    : (["g"] as UnitCode[]);

  function isScheduled(row: ShoppingRow): boolean {
    return row.buyOn !== null && row.buyOn > today;
  }

  /** Units that make sense for an existing row: what it's in, what it's stocked in. */
  function unitsFor(row: ShoppingRow): UnitCode[] {
    const ingredient = catalogue.find((item) => item.id === row.ingredientId);
    const options: UnitCode[] = [
      ...(row.unit !== null && isUnitCode(row.unit) ? [row.unit] : []),
      ...(ingredient ? [ingredient.stockUnit, ...entryUnits(ingredient)] : []),
    ];
    return [...new Set(options.length > 0 ? options : (["each"] as UnitCode[]))];
  }

  function startEdit(row: ShoppingRow) {
    const current = row.unit !== null && isUnitCode(row.unit) ? row.unit : unitsFor(row)[0];
    setEditing({
      id: row.id,
      quantity: row.quantity === null ? "" : String(row.quantity),
      unit: current ?? "each",
      buyOn: row.buyOn ?? "",
    });
    setEditError(null);
  }

  function saveEdit(row: ShoppingRow) {
    if (!editing) return;
    const quantityChanged =
      editing.quantity !== "" &&
      (Number(editing.quantity) !== row.quantity || editing.unit !== row.unit);
    const buyOnChanged = editing.buyOn !== (row.buyOn ?? "");
    if (!quantityChanged && !buyOnChanged) return;

    const quantity = Number(editing.quantity);
    const unit = editing.unit;
    const nextBuyOn = editing.buyOn === "" ? null : editing.buyOn;

    startTransition(async () => {
      if (quantityChanged) {
        applyOptimistic({ kind: "edit", id: row.id, quantity, unit });
        const result = await updateShoppingItem(row.id, { quantity, unit });
        if (result.error) {
          setEditError(result.error);
          return;
        }
      }

      if (buyOnChanged) {
        applyOptimistic({ kind: "schedule", id: row.id, buyOn: nextBuyOn });
        const result = await scheduleShoppingItem(row.id, { buyOn: nextBuyOn });
        if (result.error) {
          setEditError(result.error);
          return;
        }
      }

      setEditing(null);
      setEditError(null);
      setMessage("Saved.");
      router.refresh();
    });
  }

  function tick(row: ShoppingRow) {
    startTransition(async () => {
      applyOptimistic({ kind: "tick", id: row.id });
      const result = await tickShoppingItem(row.id);
      setMessage(result.error ?? result.message ?? null);
      if (!result.error) router.refresh();
    });
  }

  function remove(row: ShoppingRow) {
    startTransition(async () => {
      applyOptimistic({ kind: "remove", id: row.id });
      const result = await removeShoppingItem(row.id);
      if (result.error) {
        setMessage(result.error);
        return;
      }
      router.refresh();
    });
  }

  function makeActive(row: ShoppingRow) {
    startTransition(async () => {
      applyOptimistic({ kind: "schedule", id: row.id, buyOn: null });
      const result = await scheduleShoppingItem(row.id, { buyOn: null });
      setMessage(result.error ?? result.message ?? null);
      if (!result.error) router.refresh();
    });
  }

  function add() {
    if (!selected || quantity === "") return;
    const label = selected.name;
    const amount = Number(quantity);
    const optimisticRow: ShoppingRow = {
      id: `pending-${Date.now()}`,
      label,
      quantity: amount,
      unit,
      display: amountDisplay(amount, unit),
      status: "pending",
      origin: "manual",
      ingredientId: selected.id,
      quantityLocked: false,
      note: null,
      buyOn: buyOn === "" ? null : buyOn,
      ticktickTaskId: null,
      ticktickProjectId: null,
      ticktickTitle: null,
    };
    startTransition(async () => {
      applyOptimistic({ kind: "add", row: optimisticRow });
      const result = await addManualItem({
        ingredientId: selected.id,
        label,
        quantity: amount,
        unit,
        ...(buyOn === "" ? {} : { buyOn }),
      });
      setMessage(result.error ?? result.message ?? null);
      if (result.error) return;
      setQuantity("");
      setBuyOn("");
      router.refresh();
    });
  }

  const activeRows = visibleRows.filter((row) => row.status === "pending" && !isScheduled(row));
  const scheduledRows = visibleRows.filter((row) => row.status === "pending" && isScheduled(row));
  const doneRows = visibleRows.filter((row) => row.status === "ticked");

  function renderRow(row: ShoppingRow) {
    const scheduled = isScheduled(row);
    const body = (
      <div className="flex items-center gap-3 px-3 py-3">
        <input
          type="checkbox"
          aria-label={scheduled ? `${row.label} is scheduled` : `Tick ${row.label}`}
          checked={row.status === "ticked"}
          disabled={row.status !== "pending" || scheduled}
          onChange={() => tick(row)}
          className="h-6 w-6 shrink-0 accent-neutral-900 disabled:opacity-40 dark:accent-neutral-100"
        />

        <div className="min-w-0 flex-1">
          <p
            className={`truncate text-sm ${row.status === "pending" ? "font-medium" : "text-neutral-500 line-through"}`}
          >
            {row.label}
          </p>

          {editing?.id === row.id ? (
            <div className="mt-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min="0.01"
                  step="any"
                  value={editing.quantity}
                  onChange={(event) =>
                    setEditing((current) =>
                      current ? { ...current, quantity: event.target.value } : current,
                    )
                  }
                  aria-label={`Amount of ${row.label}`}
                  className="h-9 w-20 rounded-lg border border-neutral-300 px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
                />
                <select
                  value={editing.unit}
                  onChange={(event) =>
                    setEditing((current) =>
                      current ? { ...current, unit: event.target.value as UnitCode } : current,
                    )
                  }
                  aria-label={`Unit for ${row.label}`}
                  className="h-9 rounded-lg border border-neutral-300 px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
                >
                  {unitsFor(row).map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-1 text-xs text-neutral-500">
                  Buy on
                  <input
                    type="date"
                    value={editing.buyOn}
                    onChange={(event) =>
                      setEditing((current) =>
                        current ? { ...current, buyOn: event.target.value } : current,
                      )
                    }
                    aria-label={`Buy-on date for ${row.label}`}
                    className="h-9 rounded-lg border border-neutral-300 px-2 text-xs dark:border-neutral-700 dark:bg-neutral-900"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => saveEdit(row)}
                  disabled={pending}
                  className="text-xs font-medium underline-offset-4 hover:underline disabled:opacity-50"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditing(null);
                    setEditError(null);
                  }}
                  disabled={pending}
                  className="text-xs text-neutral-500 underline-offset-4 hover:underline"
                >
                  Cancel
                </button>
              </div>
              {editError !== null && (
                <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                  {editError}
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-neutral-500">
              {row.display || "no amount"}
              {row.note === null ? "" : ` · ${row.note}`}
              {row.origin === "generated" ? " · from plan" : ""}
              {row.quantityLocked ? " · edited" : ""}
              {scheduled ? ` · buy ${row.buyOn}` : ""}
            </p>
          )}
        </div>
      </div>
    );

    if (row.status !== "pending") return body;

    const actions = [
      {
        key: "edit",
        label: "Edit",
        icon: <Pencil size={15} />,
        onClick: () => startEdit(row),
        tone: "primary" as const,
      },
      ...(scheduled
        ? [
            {
              key: "activate",
              label: "Buy now",
              icon: <CalendarCheck size={15} />,
              onClick: () => makeActive(row),
            },
          ]
        : []),
      {
        key: "remove",
        label: "Remove",
        icon: <Trash2 size={15} />,
        onClick: () => remove(row),
      },
    ];

    return <SwipeActions actions={actions}>{body}</SwipeActions>;
  }

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
        <h2 className="mb-3 text-sm font-medium">Add an item</h2>
        <div className="grid gap-2 sm:grid-cols-[1fr_6rem_5rem_auto]">
          <IngredientPicker
            options={catalogue}
            value={ingredientId}
            onSelect={(option) => {
              setCatalogue((current) =>
                current.some((item) => item.id === option.id) ? current : [...current, option],
              );
              setIngredientId(option.id);

              const preferred = preferredBuyAmount(option);
              const preferredUnit = preferred?.unit ?? option.defaultBuyUnit;
              setUnit(
                preferredUnit !== null && isUnitCode(preferredUnit)
                  ? preferredUnit
                  : baseUnitFor(option.stockUnit),
              );
              setQuantity(preferred === null ? "" : String(preferred.size));
            }}
          />

          <input
            type="number"
            min="0.01"
            step="any"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            placeholder="Qty"
            aria-label="Quantity"
            className="rounded-lg border border-neutral-300 px-2 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />

          <select
            value={unit}
            onChange={(event) => setUnit(event.target.value as UnitCode)}
            aria-label="Unit"
            className="rounded-lg border border-neutral-300 px-2 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          >
            {units.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={add}
            disabled={pending || quantity === "" || !selected}
            className="rounded-lg bg-neutral-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
          >
            Add
          </button>
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-xs text-neutral-500">
            Buy on
            <input
              type="date"
              value={buyOn}
              onChange={(event) => setBuyOn(event.target.value)}
              className="rounded-lg border border-neutral-300 px-2 py-1.5 text-xs dark:border-neutral-700 dark:bg-neutral-900"
            />
            <span>optional — future dates wait in Scheduled</span>
          </label>
          <p className="text-xs text-neutral-500">
            Ticking adds it to the pantry with a best-before date.
          </p>
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-neutral-500">
          {activeRows.length} to buy
          {scheduledRows.length > 0 ? ` · ${scheduledRows.length} scheduled` : ""} ·{" "}
          {doneRows.length} bought
        </p>
        <span className="text-xs text-neutral-400">Week of {week}</span>
      </div>

      {message !== null && (
        <p className="rounded-lg bg-neutral-100 px-3 py-2 text-sm dark:bg-neutral-900">{message}</p>
      )}

      {visibleRows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-neutral-300 px-6 py-10 text-center text-sm text-neutral-500 dark:border-neutral-700">
          The list is empty. Plan some meals and hit “Generate shopping list”, or add an item above.
        </p>
      ) : (
        <div className="space-y-4">
          {activeRows.length > 0 && (
            <ul className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
              {activeRows.map((row) => (
                <li key={row.id}>{renderRow(row)}</li>
              ))}
            </ul>
          )}

          {scheduledRows.length > 0 && (
            <details className="overflow-hidden rounded-xl border border-neutral-200 dark:border-neutral-800">
              <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-neutral-600 dark:text-neutral-300">
                Scheduled · {scheduledRows.length}
              </summary>
              <ul className="divide-y divide-neutral-200 border-t border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
                {scheduledRows.map((row) => (
                  <li key={row.id}>{renderRow(row)}</li>
                ))}
              </ul>
            </details>
          )}

          {doneRows.length > 0 && (
            <ul className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
              {doneRows.map((row) => (
                <li key={row.id}>{renderRow(row)}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
