"use client";

import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState, useTransition } from "react";
import { addEquipment, removeEquipment } from "@/actions/equipment";
import type { EquipmentItem } from "@/lib/equipment";

/**
 * Kitchen kit: tins, trays, tools. This is deliberately separate from the
 * ingredient ledger, so it never shows up in recipes, shopping or stock sums.
 */
export function EquipmentSection({ items }: { items: readonly EquipmentItem[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [list, setList] = useState<EquipmentItem[]>([...items]);
  const [name, setName] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [notes, setNotes] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The server refresh is the source of truth; the local copy only bridges the
  // gap between a successful add and the refreshed page.
  useEffect(() => {
    setList([...items]);
  }, [items]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const nextName = name.trim();
    const nextQuantity = Number(quantity || 1);
    const nextNotes = notes.trim() === "" ? null : notes.trim();

    startTransition(async () => {
      const result = await addEquipment({
        name: nextName,
        quantity: nextQuantity,
        notes: nextNotes ?? undefined,
      });
      if (result.error) {
        setError(result.error);
        return;
      }

      // Show it immediately; the refresh below replaces this optimistic row
      // with the database copy (and the real id).
      setList((current) => {
        const existing = current.find((item) => item.name === nextName);
        if (existing) {
          // Put the changed row at the top until the refresh sorts it back.
          return [
            { ...existing, quantity: Math.min(99, existing.quantity + nextQuantity) },
            ...current.filter((item) => item.id !== existing.id),
          ];
        }
        return [
          { id: `pending-${Date.now()}`, name: nextName, quantity: nextQuantity, notes: nextNotes },
          ...current,
        ];
      });

      setName("");
      setQuantity("1");
      setNotes("");
      setMessage(result.message ?? null);
      router.refresh();
    });
  }

  function remove(item: EquipmentItem) {
    startTransition(async () => {
      const result = await removeEquipment(item.id);
      if (result.error) {
        setError(result.error);
        return;
      }
      setList((current) => current.filter((entry) => entry.id !== item.id));
      setError(null);
      setMessage(result.message ?? null);
      router.refresh();
    });
  }

  return (
    <section className="mt-10">
      <div className="mb-3">
        <h2 className="text-lg font-semibold tracking-tight">Equipment</h2>
        <p className="text-sm text-neutral-500">Tins, trays and tools — not stock.</p>
      </div>

      <form
        onSubmit={submit}
        className="grid gap-2 rounded-xl border border-neutral-200 p-3 sm:grid-cols-[1fr_5rem_1fr_auto] dark:border-neutral-800"
      >
        <label className="space-y-1 text-sm">
          <span className="text-xs text-neutral-500">Item</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="20 cm springform tin"
            required
            maxLength={80}
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-xs text-neutral-500">Qty</span>
          <input
            type="number"
            min="1"
            max="99"
            step="1"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm tabular-nums dark:border-neutral-700 dark:bg-neutral-900"
          />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-xs text-neutral-500">Notes</span>
          <input
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            placeholder="Loose base, lives in the cupboard"
            maxLength={200}
            className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
          />
        </label>
        <button
          type="submit"
          disabled={pending || name.trim() === ""}
          className="flex items-center justify-center gap-1.5 self-end rounded-lg bg-neutral-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
        >
          <Plus size={15} /> Add
        </button>
      </form>

      {error !== null && (
        <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      {message !== null && error === null && (
        <p role="status" className="mt-2 text-sm text-neutral-500">
          {message}
        </p>
      )}

      {list.length > 0 ? (
        <ul className="mt-3 divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
          {list.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">
                  {item.name}
                  {item.quantity > 1 && (
                    <span className="ml-2 text-xs font-normal text-neutral-500">
                      ×{item.quantity}
                    </span>
                  )}
                </p>
                {item.notes !== null && item.notes !== "" && (
                  <p className="truncate text-xs text-neutral-500">{item.notes}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => remove(item)}
                disabled={pending}
                aria-label={`Remove ${item.name}`}
                className="shrink-0 rounded-md border border-neutral-300 p-2 text-neutral-500 disabled:opacity-50 dark:border-neutral-700"
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 rounded-xl border border-dashed border-neutral-300 px-4 py-6 text-center text-sm text-neutral-500 dark:border-neutral-700">
          No equipment listed yet.
        </p>
      )}
    </section>
  );
}
