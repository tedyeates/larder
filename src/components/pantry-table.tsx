"use client";

import { Cog, Eraser, Pencil } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState, useTransition } from "react";
import { clearStock } from "@/actions/stock";
import { formatQuantity } from "@/domain/units";
import type { IngredientOption } from "@/lib/catalogue";
import type { PantryRow } from "@/lib/pantry";
import { AddStockSheet } from "./add-stock-sheet";
import { EditIngredientSheet } from "./edit-ingredient-sheet";
import { PantryStepper } from "./pantry-stepper";
import { StockSheet } from "./stock-sheet";
import { SwipeActions } from "./swipe-actions";

type Filter = "in-stock" | "attention" | "all";

function chipClass(status: PantryRow["status"]): string {
  if (status === "Out") return "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300";
  if (status === "Use soon")
    return "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300";
  if (status === "Low")
    return "bg-orange-50 text-orange-700 dark:bg-orange-950 dark:text-orange-300";
  return "bg-neutral-100 text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400";
}

function matchesFilter(row: PantryRow, filter: Filter): boolean {
  if (filter === "all") return true;
  // The pantry is stock, not catalogue: zero-quantity rows are opt-in.
  if (filter === "in-stock") return row.status !== "Out";
  // "Running out" means low now, or ran out recently — not everything you have
  // never bought.
  return row.status === "Low" || row.useSoon || row.expired || row.recentlyRanOut;
}

export function PantryTable({
  rows,
  ingredients,
}: {
  rows: readonly PantryRow[];
  ingredients: readonly IngredientOption[];
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("in-stock");
  const [selected, setSelected] = useState<PantryRow | null>(null);
  const [editing, setEditing] = useState<PantryRow | null>(null);
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [preview, setPreview] = useState<Readonly<Record<string, number>>>({});
  const [, startClearing] = useTransition();

  // The stepper reports its optimistic total so the row moves as soon as a tap
  // lands, without waiting for the write to come back.
  const showPreview = useCallback((id: string, onHand: number | null) => {
    setPreview((current) => {
      if (onHand === null) {
        if (!(id in current)) return current;
        const next = { ...current };
        delete next[id];
        return next;
      }
      if (current[id] === onHand) return current;
      return { ...current, [id]: onHand };
    });
  }, []);

  function clear(row: PantryRow) {
    if (!window.confirm(`Clear all ${row.name} from the pantry?`)) return;
    startClearing(async () => {
      const result = await clearStock(row.id);
      setMessage(result.error ?? result.message ?? null);
      router.refresh();
    });
  }

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter(
      (row) =>
        matchesFilter(row, filter) && (needle === "" || row.name.toLowerCase().includes(needle)),
    );
  }, [rows, query, filter]);

  const groups = useMemo(() => {
    const byCategory = new Map<string, { label: string; sortOrder: number; rows: PantryRow[] }>();
    for (const row of visible) {
      const existing = byCategory.get(row.categoryId);
      if (existing) {
        existing.rows.push(row);
      } else {
        byCategory.set(row.categoryId, {
          label: row.category,
          sortOrder: row.categorySortOrder,
          rows: [row],
        });
      }
    }
    return [...byCategory.entries()]
      .sort((a, b) => a[1].sortOrder - b[1].sortOrder || a[1].label.localeCompare(b[1].label))
      .map(([category, group]) => ({ category, label: group.label, rows: group.rows }));
  }, [visible]);

  const inStock = rows.filter((row) => row.status !== "Out").length;
  const attention = rows.filter(
    (row) => row.status === "Low" || row.useSoon || row.expired || row.recentlyRanOut,
  ).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 items-center gap-2">
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search ingredients"
            aria-label="Search ingredients"
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm outline-none focus:border-neutral-900 sm:max-w-xs dark:border-neutral-700 dark:bg-neutral-900 dark:focus:border-neutral-100"
          />
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="shrink-0 rounded-lg bg-neutral-900 px-3 py-2 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
          >
            + Add item
          </button>
        </div>

        <div
          className="flex gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-900"
          role="tablist"
        >
          {(
            [
              ["in-stock", "In stock"],
              ["attention", "Running out"],
              ["all", "All"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={filter === value}
              onClick={() => setFilter(value)}
              className={`flex-1 rounded-md px-3 py-1.5 text-sm whitespace-nowrap ${
                filter === value
                  ? "bg-white font-medium text-neutral-900 shadow-sm dark:bg-neutral-800 dark:text-neutral-100"
                  : "text-neutral-500"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <p className="text-sm text-neutral-500">
        {inStock} in stock · {attention} need attention · {visible.length} shown
        <span className="block text-xs">
          Tap − / + to move stock; pick the step between them (10 g or 10 ml by default).
        </span>
      </p>

      {message !== null && (
        <p className="rounded-lg bg-neutral-100 px-3 py-2 text-sm dark:bg-neutral-900">{message}</p>
      )}

      {groups.length === 0 ? (
        <div className="rounded-xl border border-dashed border-neutral-300 px-6 py-10 text-center dark:border-neutral-700">
          <p className="text-sm text-neutral-500">
            {filter === "in-stock" && query.trim() === ""
              ? "Nothing in the pantry yet."
              : filter === "attention" && query.trim() === ""
                ? "Nothing is running low or ran out this week."
                : "Nothing matches. Clear the search or switch filters."}
          </p>
          {filter === "in-stock" && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => setAdding(true)}
                className="rounded-lg bg-neutral-900 px-3 py-2 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
              >
                + Add an item
              </button>
              <button
                type="button"
                onClick={() => setFilter("all")}
                className="text-sm text-neutral-600 underline underline-offset-4 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
              >
                Show all {rows.length} ingredients
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {groups.map((group) => (
            <section key={group.category} className="space-y-1">
              <h2 className="px-1 text-xs font-medium tracking-wide text-neutral-500 uppercase">
                {group.label}
              </h2>
              <ul className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
                {group.rows.map((row) => {
                  const previewOnHand = preview[row.id];
                  const onHand = previewOnHand ?? row.onHand;
                  const status: PantryRow["status"] =
                    previewOnHand === undefined
                      ? row.status
                      : onHand <= 0
                        ? "Out"
                        : row.status === "Out"
                          ? "OK"
                          : row.status;

                  return (
                    <li key={row.id} className="flex items-stretch">
                      <div className="min-w-0 flex-1">
                        <SwipeActions
                          actions={[
                            {
                              key: "adjust",
                              label: "Adjust",
                              icon: <Pencil size={15} />,
                              onClick: () => setSelected(row),
                              tone: "primary",
                            },
                            {
                              key: "edit",
                              label: "Edit",
                              icon: <Cog size={15} />,
                              onClick: () => setEditing(row),
                            },
                            ...(row.onHand > 0
                              ? [
                                  {
                                    key: "clear",
                                    label: "Clear",
                                    icon: <Eraser size={15} />,
                                    onClick: () => clear(row),
                                  },
                                ]
                              : []),
                          ]}
                        >
                          <div className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-medium">{row.name}</p>
                              <p className="text-xs text-neutral-500">
                                {onHand <= 0
                                  ? row.ranOutLabel === null
                                    ? "Not in stock"
                                    : `Ran out ${row.ranOutLabel}`
                                  : row.useBy === null
                                    ? "No use-by"
                                    : `Use by ${row.useBy}`}
                                {row.expired ? " · expired" : ""}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:flex-nowrap sm:gap-3">
                              <span className="text-sm tabular-nums">
                                {formatQuantity(onHand, row)}
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-xs font-medium ${chipClass(status)}`}
                              >
                                {status}
                              </span>
                              {row.low && status !== "Low" && (
                                <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400">
                                  low
                                </span>
                              )}
                            </div>
                          </div>
                        </SwipeActions>
                      </div>

                      <div className="flex shrink-0 items-center border-l border-neutral-200 bg-white px-1.5 dark:border-neutral-800 dark:bg-neutral-950">
                        <PantryStepper row={row} onPreview={showPreview} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}

      {selected !== null && <StockSheet row={selected} onClose={() => setSelected(null)} />}
      {editing !== null && (
        <EditIngredientSheet
          row={editing}
          ingredients={ingredients}
          categories={[...new Set(ingredients.map((item) => item.category))].sort((a, b) =>
            a.localeCompare(b),
          )}
          onClose={() => setEditing(null)}
        />
      )}
      {adding && <AddStockSheet ingredients={ingredients} onClose={() => setAdding(false)} />}
    </div>
  );
}
