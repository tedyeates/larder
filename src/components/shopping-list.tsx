"use client";

import { Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";
import {
  addManualItem,
  removeShoppingItem,
  tickShoppingItem,
  updateShoppingItem,
} from "@/actions/shop";
import { groupByAisle, sortShoppingList } from "@/domain/shopping";
import { baseUnitFor, entryUnits, isUnitCode, type UnitCode } from "@/domain/units";
import type { IngredientOption } from "@/lib/catalogue";
import type { ShoppingRow } from "@/lib/shop";
import type { ShopWithAisles } from "@/lib/shops";
import { IngredientPicker } from "./ingredient-picker";
import { SwipeActions } from "./swipe-actions";

type OptimisticChange =
  | { kind: "tick"; id: string }
  | { kind: "remove"; id: string }
  | { kind: "edit"; id: string; quantity: number; unit: UnitCode }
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
    case "add":
      return [change.row, ...rows];
  }
}

export function ShoppingList({
  rows,
  shops,
  selectedShopId,
  ingredients,
  week,
}: {
  rows: readonly ShoppingRow[];
  shops: readonly ShopWithAisles[];
  selectedShopId: string | null;
  ingredients: readonly IngredientOption[];
  week: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [visibleRows, applyOptimistic] = useOptimistic(rows, applyChange);
  const [message, setMessage] = useState<string | null>(null);
  const [ingredientId, setIngredientId] = useState("");
  const [catalogue, setCatalogue] = useState<IngredientOption[]>([...ingredients]);
  const [quantity, setQuantity] = useState("");
  const [unit, setUnit] = useState<UnitCode>("g");
  const [editing, setEditing] = useState<{
    id: string;
    quantity: string;
    unit: UnitCode;
  } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  const selected = catalogue.find((item) => item.id === ingredientId);
  const selectedShop = shops.find((shop) => shop.id === selectedShopId) ?? null;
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
    });
    setEditError(null);
  }

  function saveEdit(row: ShoppingRow) {
    if (!editing) return;
    const quantityChanged =
      editing.quantity !== "" &&
      (Number(editing.quantity) !== row.quantity || editing.unit !== row.unit);
    if (!quantityChanged) return;

    const quantity = Number(editing.quantity);
    const unit = editing.unit;

    startTransition(async () => {
      applyOptimistic({ kind: "edit", id: row.id, quantity, unit });
      const result = await updateShoppingItem(row.id, { quantity, unit });
      if (result.error) {
        setEditError(result.error);
        return;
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
      ticktickTaskId: null,
      ticktickProjectId: null,
      ticktickTitle: null,
      shopId: null,
      shopName: null,
      shopSortOrder: null,
      aisleId: null,
      aisleName: null,
      aisleSortOrder: null,
    };
    startTransition(async () => {
      applyOptimistic({ kind: "add", row: optimisticRow });
      const result = await addManualItem({
        ingredientId: selected.id,
        label,
        quantity: amount,
        unit,
      });
      setMessage(result.error ?? result.message ?? null);
      if (result.error) return;
      setQuantity("");
      router.refresh();
    });
  }

  // A selected shop keeps its own items plus anything not routed yet, so a new
  // ingredient can never disappear from every shop view.
  const scopedRows =
    selectedShopId === null
      ? visibleRows
      : visibleRows.filter((row) => row.shopId === selectedShopId || row.shopId === null);
  const orderedRows = sortShoppingList(scopedRows, selectedShopId);
  const pendingRows = orderedRows.filter((row) => row.status === "pending");
  const doneRows = orderedRows.filter((row) => row.status === "ticked");
  const pendingGroups = groupByAisle(pendingRows, selectedShopId === null);

  function renderRow(row: ShoppingRow) {
    const body = (
      <div className="flex items-center gap-3 px-3 py-3">
        <input
          type="checkbox"
          aria-label={`Tick ${row.label}`}
          checked={row.status === "ticked"}
          disabled={row.status !== "pending"}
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
              {row.status === "ticked"
                ? ` · ${row.shopName ?? "No shop"}${row.aisleName === null ? "" : ` / ${row.aisleName}`}`
                : ""}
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
      <section className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-medium">Shop</h2>
          <Link
            href="/settings/shops"
            className="text-xs text-neutral-500 underline underline-offset-4 hover:text-neutral-900 dark:hover:text-neutral-100"
          >
            Edit shops &amp; aisles
          </Link>
        </div>
        <div className="flex flex-wrap gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-900">
          <Link
            href="/shop"
            aria-current={selectedShopId === null ? "page" : undefined}
            className={`flex-1 rounded-md px-3 py-1.5 text-center text-sm whitespace-nowrap ${
              selectedShopId === null
                ? "bg-white font-medium text-neutral-900 shadow-sm dark:bg-neutral-800 dark:text-neutral-100"
                : "text-neutral-500"
            }`}
          >
            All shops
          </Link>
          {shops.map((shop) => (
            <Link
              key={shop.id}
              href={`/shop?shop=${shop.id}`}
              aria-current={selectedShopId === shop.id ? "page" : undefined}
              className={`flex-1 rounded-md px-3 py-1.5 text-center text-sm whitespace-nowrap ${
                selectedShopId === shop.id
                  ? "bg-white font-medium text-neutral-900 shadow-sm dark:bg-neutral-800 dark:text-neutral-100"
                  : "text-neutral-500"
              }`}
            >
              {shop.name}
            </Link>
          ))}
        </div>
        <p className="text-xs text-neutral-500">
          {selectedShop === null
            ? "All shops, grouped in shop and aisle order."
            : `${selectedShop.name}: items sorted by aisle. Unassigned items stay at the end.`}
        </p>
      </section>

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
              setUnit(
                option.defaultBuyUnit !== null && isUnitCode(option.defaultBuyUnit)
                  ? option.defaultBuyUnit
                  : baseUnitFor(option.stockUnit),
              );
              if (option.defaultBuySize !== null) {
                setQuantity(String(option.defaultBuySize));
              }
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
        <p className="mt-2 text-xs text-neutral-500">
          Ticking adds it to the pantry with a best-before date.
        </p>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-neutral-500">
          {pendingRows.length} to buy · {doneRows.length} bought
        </p>
        <span className="text-xs text-neutral-400">Week of {week}</span>
      </div>

      {message !== null && (
        <p className="rounded-lg bg-neutral-100 px-3 py-2 text-sm dark:bg-neutral-900">{message}</p>
      )}

      {scopedRows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-neutral-300 px-6 py-10 text-center text-sm text-neutral-500 dark:border-neutral-700">
          {visibleRows.length === 0
            ? "The list is empty. Plan some meals and hit “Generate shopping list”, or add an item above."
            : `Nothing to buy at ${selectedShop?.name ?? "that shop"} right now.`}
        </p>
      ) : (
        <div className="space-y-5">
          {pendingGroups.map((group) => (
            <section key={group.key} className="space-y-1">
              <h2 className="px-1 text-xs font-medium tracking-wide text-neutral-500 uppercase">
                {group.label}
              </h2>
              <ul className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
                {group.rows.map((row) => (
                  <li key={row.id}>{renderRow(row)}</li>
                ))}
              </ul>
            </section>
          ))}

          {doneRows.length > 0 && (
            <section className="space-y-1">
              <h2 className="px-1 text-xs font-medium tracking-wide text-neutral-500 uppercase">
                Bought
              </h2>
              <ul className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
                {doneRows.map((row) => (
                  <li key={row.id}>{renderRow(row)}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
