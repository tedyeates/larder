"use client";

import { ChevronDown, GripVertical, Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from "react";
import {
  addManualItem,
  removeShoppingItem,
  tickShoppingItem,
  untickShoppingItem,
  updateShoppingItem,
} from "@/actions/shop";
import { setIngredientLocation } from "@/actions/shops";
import { groupByAisle, sortShoppingList } from "@/domain/shopping";
import { baseUnitFor, entryUnits, isUnitCode, type UnitCode } from "@/domain/units";
import type { IngredientOption } from "@/lib/catalogue";
import type { ShoppingMealUses, ShoppingRow } from "@/lib/shop";
import type { ShopWithAisles } from "@/lib/shops";
import { IngredientPicker } from "./ingredient-picker";
import { SwipeActions } from "./swipe-actions";
import { useToast } from "./toast";

type OptimisticChange =
  | { kind: "tick"; id: string }
  | { kind: "untick"; id: string }
  | { kind: "remove"; id: string }
  | { kind: "edit"; id: string; quantity: number; unit: UnitCode }
  | { kind: "add"; row: ShoppingRow }
  | {
      kind: "move";
      id: string;
      shopId: string | null;
      shopName: string | null;
      shopSortOrder: number | null;
      aisleId: string | null;
      aisleName: string | null;
      aisleSortOrder: number | null;
    };

interface DragState {
  readonly row: ShoppingRow;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly x: number;
  readonly y: number;
  readonly started: boolean;
  readonly targetKey: string | null;
}

interface DropZone {
  readonly key: string;
  readonly label: string;
}

function aisleDropKey(shopId: string | null, aisleId: string | null): string {
  return `aisle|${shopId ?? ""}|${aisleId ?? ""}`;
}

function shopDropKey(shopId: string): string {
  return `shop|${shopId}|`;
}

function parseDropKey(key: string): { shopId: string | null; aisleId: string | null } | null {
  const [kind, shopPart = "", aislePart = ""] = key.split("|");
  if (kind === "shop") return { shopId: shopPart || null, aisleId: null };
  if (kind === "aisle") return { shopId: shopPart || null, aisleId: aislePart || null };
  return null;
}

function dropTargetAt(x: number, y: number): string | null {
  const element = document.elementFromPoint(x, y);
  return element?.closest<HTMLElement>("[data-drop-key]")?.dataset.dropKey ?? null;
}

function amountDisplay(quantity: number, unit: string): string {
  return `${Math.round(quantity * 1000) / 1000} ${unit}`.trim();
}

const MEAL_DAY_LABEL = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function mealDayLabel(day: string): string {
  return MEAL_DAY_LABEL.format(new Date(`${day}T00:00:00Z`));
}

function rowMeta(row: ShoppingRow): string {
  const parts = [row.display || "no amount"];
  if (row.note !== null) parts.push(row.note);
  if (row.origin === "generated") parts.push("from plan");
  if (row.quantityLocked) parts.push("edited");
  if (row.status === "ticked") {
    parts.push(
      `${row.shopName ?? "No shop"}${row.aisleName === null ? "" : ` / ${row.aisleName}`}`,
    );
  }
  return parts.join(" · ");
}

/** Fold one change into the list so the screen responds before the database does. */
function applyChange(rows: readonly ShoppingRow[], change: OptimisticChange): ShoppingRow[] {
  switch (change.kind) {
    case "tick":
      return rows.map((row) => (row.id === change.id ? { ...row, status: "ticked" } : row));
    case "untick":
      return rows.map((row) => (row.id === change.id ? { ...row, status: "pending" } : row));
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
    case "move":
      return rows.map((row) =>
        row.id === change.id
          ? {
              ...row,
              shopId: change.shopId,
              shopName: change.shopName,
              shopSortOrder: change.shopSortOrder,
              aisleId: change.aisleId,
              aisleName: change.aisleName,
              aisleSortOrder: change.aisleSortOrder,
            }
          : row,
      );
  }
}

export function ShoppingList({
  rows,
  shops,
  selectedShopId,
  ingredients,
  week,
  mealUses,
}: {
  rows: readonly ShoppingRow[];
  shops: readonly ShopWithAisles[];
  selectedShopId: string | null;
  ingredients: readonly IngredientOption[];
  week: string;
  mealUses: ShoppingMealUses;
}) {
  const router = useRouter();
  const { showToast } = useToast();
  const [pending, startTransition] = useTransition();
  const [visibleRows, applyOptimistic] = useOptimistic(rows, applyChange);
  const [message, setMessage] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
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
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  function toggleSelecting() {
    if (selecting) setSelectedIds(new Set());
    setSelecting(!selecting);
  }

  function toggleSelected(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // Keep scrolling when the pointer nears the top or bottom edge, so a drop
  // target further down the list can still be reached in one gesture.
  useEffect(() => {
    if (!drag?.started) return;
    let frame = 0;
    const tick = () => {
      const current = dragRef.current;
      if (current?.started) {
        const edge = 72;
        const delta = current.y < edge ? -14 : current.y > window.innerHeight - edge ? 14 : 0;
        if (delta !== 0) {
          const before = window.scrollY;
          window.scrollBy(0, delta);
          if (window.scrollY !== before) {
            const next = { ...current, targetKey: dropTargetAt(current.x, current.y) };
            dragRef.current = next;
            setDrag(next);
          }
        }
      }
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [drag?.started]);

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
      if (result.error) {
        setMessage(result.error);
        router.refresh();
        return;
      }
      setMessage(result.message ?? null);
      showToast({
        message: result.message ?? `${row.label} ticked.`,
        undo: async () => {
          const undone = await untickShoppingItem(row.id);
          if (undone.error) setMessage(undone.error);
          router.refresh();
        },
      });
      router.refresh();
    });
  }

  function untick(row: ShoppingRow) {
    startTransition(async () => {
      applyOptimistic({ kind: "untick", id: row.id });
      const result = await untickShoppingItem(row.id);
      setMessage(result.error ?? result.message ?? null);
      router.refresh();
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

  function moveRow(row: ShoppingRow, targetKey: string) {
    const ingredientId = row.ingredientId;
    if (ingredientId === null) return;
    const destination = parseDropKey(targetKey);
    if (!destination) return;

    const nextShop =
      destination.shopId === null
        ? null
        : (shops.find((shop) => shop.id === destination.shopId) ?? null);
    if (destination.shopId !== null && nextShop === null) return;

    const nextAisle =
      nextShop === null || destination.aisleId === null
        ? null
        : (nextShop.aisles.find((aisle) => aisle.id === destination.aisleId) ?? null);
    if (destination.aisleId !== null && nextAisle === null) return;

    // A shop tab means "move to this shop"; if the item is already there, keep its aisle.
    if (targetKey.startsWith("shop|") && nextShop?.id === row.shopId) return;
    if (nextShop?.id === row.shopId && (nextAisle?.id ?? null) === row.aisleId) return;

    const shopId = nextShop?.id ?? null;
    const aisleId = nextAisle?.id ?? null;
    const destinationLabel =
      nextShop === null
        ? "No shop"
        : nextAisle === null
          ? nextShop.name
          : `${nextShop.name} · ${nextAisle.name}`;

    startTransition(async () => {
      applyOptimistic({
        kind: "move",
        id: row.id,
        shopId,
        shopName: nextShop?.name ?? null,
        shopSortOrder: nextShop?.sortOrder ?? null,
        aisleId,
        aisleName: nextAisle?.name ?? null,
        aisleSortOrder: nextAisle?.sortOrder ?? null,
      });
      const result = await setIngredientLocation({ ingredientId, shopId, aisleId });
      if (result.error) {
        setMessage(result.error);
        router.refresh();
        return;
      }
      setMessage(`${row.label} moved to ${destinationLabel}.`);
      router.refresh();
    });
  }

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>, row: ShoppingRow) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      row,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      started: false,
      targetKey: null,
    };
  }

  function moveDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    event.stopPropagation();

    const x = event.clientX;
    const y = event.clientY;
    const started = current.started || Math.hypot(x - current.startX, y - current.startY) > 6;
    if (!started) {
      dragRef.current = { ...current, x, y };
      return;
    }

    const next: DragState = {
      ...current,
      x,
      y,
      started: true,
      targetKey: dropTargetAt(x, y),
    };
    dragRef.current = next;
    setDrag(next);
  }

  function endDrag(event: ReactPointerEvent<HTMLButtonElement>, allowDrop: boolean) {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    setDrag(null);
    if (allowDrop && current.started && current.targetKey !== null) {
      moveRow(current.row, current.targetKey);
    }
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
  const dragActive = drag?.started === true;
  const selectedRows = visibleRows.filter((row) => selectedIds.has(row.id));

  // While a row is being dragged, also offer drop zones for aisles that are
  // currently empty so every aisle (and each shop's "No aisle") is reachable.
  const existingDropKeys = new Set(
    pendingGroups.map((group) => {
      const first = group.rows[0];
      return aisleDropKey(first?.shopId ?? null, first?.aisleId ?? null);
    }),
  );
  const extraDropTargets: DropZone[] = [];
  if (dragActive) {
    const scopeShops =
      selectedShopId === null ? shops : shops.filter((shop) => shop.id === selectedShopId);
    for (const shop of scopeShops) {
      for (const aisle of shop.aisles) {
        const key = aisleDropKey(shop.id, aisle.id);
        if (!existingDropKeys.has(key)) {
          extraDropTargets.push({
            key,
            label: selectedShopId === null ? `${shop.name} · ${aisle.name}` : aisle.name,
          });
        }
      }
      const noAisleKey = aisleDropKey(shop.id, null);
      if (!existingDropKeys.has(noAisleKey)) {
        extraDropTargets.push({
          key: noAisleKey,
          label: selectedShopId === null ? `${shop.name} · No aisle` : "No aisle",
        });
      }
    }
  }

  function renderRow(row: ShoppingRow) {
    if (selecting) {
      const selected = selectedIds.has(row.id);
      return (
        <label
          className={`flex cursor-pointer items-center gap-3 px-3 py-3 ${
            selected ? "bg-neutral-100 dark:bg-neutral-900" : ""
          }`}
        >
          <input
            type="checkbox"
            checked={selected}
            onChange={() => toggleSelected(row.id)}
            className="h-5 w-5 shrink-0 accent-neutral-900 dark:accent-neutral-100"
          />
          <span className="min-w-0 flex-1">
            <span
              className={`block truncate text-sm font-medium ${
                row.status === "ticked" ? "text-neutral-500 line-through" : ""
              }`}
            >
              {row.label}
            </span>
            <span className="block text-xs text-neutral-500">{rowMeta(row)}</span>
          </span>
        </label>
      );
    }

    const canDrag = row.status === "pending" && row.ingredientId !== null;
    const body = (
      <div className="flex items-center gap-2 px-3 py-3">
        {canDrag && (
          <button
            type="button"
            aria-label={`Drag ${row.label} to change aisle or shop`}
            title="Drag to move"
            onPointerDown={(event) => startDrag(event, row)}
            onPointerMove={moveDrag}
            onPointerUp={(event) => endDrag(event, true)}
            onPointerCancel={(event) => endDrag(event, false)}
            onContextMenu={(event) => event.preventDefault()}
            className="-ml-1 flex h-8 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-neutral-400 select-none hover:text-neutral-700 active:cursor-grabbing dark:hover:text-neutral-200"
          >
            <GripVertical size={16} aria-hidden="true" />
          </button>
        )}
        <input
          type="checkbox"
          aria-label={row.status === "ticked" ? `Untick ${row.label} to undo` : `Tick ${row.label}`}
          checked={row.status === "ticked"}
          onChange={() => (row.status === "ticked" ? untick(row) : tick(row))}
          className="h-6 w-6 shrink-0 accent-neutral-900 dark:accent-neutral-100"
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
            <p className="text-xs text-neutral-500">{rowMeta(row)}</p>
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
    <div className={`space-y-5 ${dragActive ? "select-none" : ""}`}>
      {dragActive && (
        <div className="pointer-events-none fixed inset-x-0 top-3 z-40 flex justify-center px-4">
          <p className="rounded-full bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white shadow-lg dark:bg-white dark:text-neutral-900">
            Drop on an aisle group, a shop tab, or a target below
          </p>
        </div>
      )}
      {dragActive && drag && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-50 flex max-w-[min(22rem,calc(100vw-2rem))] items-center gap-2 rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm font-medium shadow-xl dark:border-neutral-700 dark:bg-neutral-900"
          style={{
            left: Math.min(Math.max(drag.x, 88), window.innerWidth - 88),
            top: Math.max(drag.y, 48),
            transform: drag.y < 96 ? "translate(-50%, 18px)" : "translate(-50%, -130%)",
          }}
        >
          <GripVertical size={15} aria-hidden="true" className="shrink-0 text-neutral-400" />
          <span className="truncate">{drag.row.label}</span>
          {drag.row.display !== "" && (
            <span className="shrink-0 text-xs font-normal text-neutral-500">
              {drag.row.display}
            </span>
          )}
        </div>
      )}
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
          {shops.map((shop) => {
            const dropKey = shopDropKey(shop.id);
            const dropping =
              dragActive && drag?.targetKey === dropKey && drag.row.shopId !== shop.id;
            return (
              <Link
                key={shop.id}
                href={`/shop?shop=${shop.id}`}
                data-drop-key={dropKey}
                aria-current={selectedShopId === shop.id ? "page" : undefined}
                className={`flex-1 rounded-md px-3 py-1.5 text-center text-sm whitespace-nowrap transition-shadow ${
                  selectedShopId === shop.id
                    ? "bg-white font-medium text-neutral-900 shadow-sm dark:bg-neutral-800 dark:text-neutral-100"
                    : "text-neutral-500"
                } ${dropping ? "ring-2 ring-neutral-900 dark:ring-neutral-100" : ""}`}
              >
                {shop.name}
              </Link>
            );
          })}
        </div>
        <p className="text-xs text-neutral-500">
          {selectedShop === null
            ? "All shops, grouped in shop and aisle order."
            : `${selectedShop.name}: items sorted by aisle. Unassigned items stay at the end.`}
        </p>
      </section>

      <section className="rounded-xl border border-neutral-200 dark:border-neutral-800">
        <button
          type="button"
          onClick={() => setAddOpen((open) => !open)}
          aria-expanded={addOpen}
          aria-controls="add-item-form"
          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
        >
          <span className="flex items-center gap-2 text-sm font-medium">
            <Plus size={16} aria-hidden="true" />
            Add an item
          </span>
          <ChevronDown
            size={16}
            aria-hidden="true"
            className={`shrink-0 text-neutral-400 transition-transform ${addOpen ? "rotate-180" : ""}`}
          />
        </button>
        <div
          id="add-item-form"
          hidden={!addOpen}
          className="border-t border-neutral-200 p-4 dark:border-neutral-800"
        >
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
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-neutral-500">
          {pendingRows.length} to buy · {doneRows.length} bought
        </p>
        <div className="flex items-center gap-3">
          {visibleRows.length > 0 && (
            <button
              type="button"
              onClick={toggleSelecting}
              aria-pressed={selecting}
              className={`rounded-md border px-2.5 py-1 text-xs ${
                selecting
                  ? "border-neutral-900 bg-neutral-900 text-white dark:border-neutral-100 dark:bg-white dark:text-neutral-900"
                  : "border-neutral-300 text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
              }`}
            >
              {selecting ? "Done" : "Select items"}
            </button>
          )}
          <span className="text-xs text-neutral-400">Week of {week}</span>
        </div>
      </div>

      {selecting && (
        <p className="text-xs text-neutral-500">
          Tap items in the list to see which meals in the plan need them.
        </p>
      )}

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
          {pendingGroups.map((group) => {
            const first = group.rows[0];
            const dropKey = aisleDropKey(first?.shopId ?? null, first?.aisleId ?? null);
            const dropping = dragActive && drag?.targetKey === dropKey;
            return (
              <section
                key={group.key}
                data-drop-key={dropKey}
                className={`space-y-1 rounded-xl transition-shadow ${
                  dropping
                    ? "ring-2 ring-neutral-900 ring-offset-2 ring-offset-white dark:ring-neutral-100 dark:ring-offset-neutral-950"
                    : ""
                }`}
              >
                <h2 className="px-1 text-xs font-medium tracking-wide text-neutral-500 uppercase">
                  {group.label}
                </h2>
                <ul className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
                  {group.rows.map((row) => (
                    <li key={row.id}>{renderRow(row)}</li>
                  ))}
                </ul>
              </section>
            );
          })}

          {dragActive && extraDropTargets.length > 0 && (
            <section className="space-y-1">
              <h2 className="px-1 text-xs font-medium tracking-wide text-neutral-500 uppercase">
                Move to another aisle or shop
              </h2>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {extraDropTargets.map((target) => {
                  const dropping = drag?.targetKey === target.key;
                  return (
                    <div
                      key={target.key}
                      data-drop-key={target.key}
                      className={`flex min-h-11 items-center rounded-xl border border-dashed px-3 py-2 text-sm transition-colors ${
                        dropping
                          ? "border-neutral-900 bg-neutral-100 font-medium text-neutral-900 dark:border-neutral-100 dark:bg-neutral-900 dark:text-neutral-100"
                          : "border-neutral-300 text-neutral-500 dark:border-neutral-700"
                      }`}
                    >
                      {target.label}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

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

      {selecting && selectedRows.length > 0 && (
        <section className="pointer-events-none fixed inset-x-0 bottom-16 z-30 mx-auto max-w-3xl px-4 sm:px-6">
          <div className="pointer-events-auto max-h-[55dvh] overflow-y-auto rounded-2xl border border-neutral-200 bg-white p-4 shadow-xl dark:border-neutral-700 dark:bg-neutral-950">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">Meals in plan</h2>
                <p className="text-xs text-neutral-500">
                  {selectedRows.length} item{selectedRows.length === 1 ? "" : "s"} selected
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="shrink-0 text-xs text-neutral-500 underline-offset-4 hover:underline"
              >
                Clear
              </button>
            </div>
            <ul className="mt-3 space-y-2">
              {selectedRows.map((row) => {
                const uses = row.ingredientId === null ? [] : (mealUses[row.ingredientId] ?? []);
                return (
                  <li
                    key={row.id}
                    className="rounded-xl border border-neutral-200 p-3 dark:border-neutral-800"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm font-medium">{row.label}</p>
                      <button
                        type="button"
                        onClick={() => toggleSelected(row.id)}
                        className="shrink-0 text-xs text-neutral-400 underline-offset-4 hover:underline hover:text-neutral-700 dark:hover:text-neutral-200"
                      >
                        Remove
                      </button>
                    </div>
                    {uses.length === 0 ? (
                      <p className="mt-1 text-xs text-neutral-500">
                        No meal in the plan uses this item.
                      </p>
                    ) : (
                      <ul className="mt-1.5 space-y-1.5">
                        {uses.map((use) => (
                          <li key={`${row.id}-${use.entryId}`}>
                            <Link
                              href={`/plan/${use.week}?view=board`}
                              className="text-sm font-medium underline decoration-neutral-300 underline-offset-4 hover:decoration-neutral-500"
                            >
                              {use.title}
                            </Link>
                            <p className="text-xs text-neutral-500">
                              {mealDayLabel(use.day)} · {use.slot} · needs {use.amount}
                              {use.status !== "planned" ? ` · ${use.status}` : ""}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}
