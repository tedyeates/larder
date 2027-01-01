"use client";

import { Check, Minus, Plus, SkipForward, Utensils } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { cookEntry } from "@/actions/cook";
import { setLeftoverPortions, skipPlanEntry } from "@/actions/plan";
import { daysBetween } from "@/domain/dates";
import { SLOTS } from "@/domain/slots";
import type { LeftoverOption, PlanEntryView } from "@/lib/plan";
import { useQuickStepper } from "./use-quick-stepper";

const DAY_LABEL = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function dayLabel(day: string): string {
  return DAY_LABEL.format(new Date(`${day}T00:00:00Z`));
}

function LeftoverStepper({
  batch,
  today,
  onMessage,
}: {
  batch: LeftoverOption;
  today: string;
  onMessage: (message: string | null) => void;
}) {
  const expired = batch.bestBefore !== null && daysBetween(today, batch.bestBefore) < 0;
  const quick = useQuickStepper({
    value: batch.portions,
    min: 0,
    max: 48,
    commit: async (next) => {
      const result = await setLeftoverPortions({ leftoverId: batch.id, portions: next });
      return { ...result, value: next };
    },
  });

  useEffect(() => {
    // Keep the page-level message from another action visible until this
    // stepper has something of its own to report.
    if (quick.message !== null) onMessage(quick.message);
  }, [onMessage, quick.message]);

  return (
    <div className="mt-2 flex items-center justify-between gap-3 rounded-lg bg-neutral-50 px-3 py-2 dark:bg-neutral-900">
      <div className="min-w-0">
        <p className="text-xs font-medium">Portions left</p>
        <p
          className={`text-xs ${expired ? "text-amber-600 dark:text-amber-400" : "text-neutral-500"}`}
        >
          {batch.bestBefore === null
            ? "No use-by date"
            : expired
              ? `Use by ${batch.bestBefore} — past its date`
              : `Use by ${batch.bestBefore}`}
        </p>
        {batch.reserved > 0 && (
          <p className="text-xs text-neutral-500">
            {batch.reserved} planned for later meals
            {batch.available > 0 ? ` · ${batch.available} free` : ""}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2" aria-busy={quick.pending}>
        <button
          type="button"
          aria-label="One portion less"
          onClick={() => quick.step(-1)}
          disabled={quick.value <= 0}
          className="grid h-9 w-9 place-items-center rounded-full border border-neutral-300 disabled:opacity-40 dark:border-neutral-700"
        >
          <Minus size={15} />
        </button>
        <span className="w-8 text-center text-lg font-semibold tabular-nums">{quick.value}</span>
        <button
          type="button"
          aria-label="One portion more"
          onClick={() => quick.step(1)}
          disabled={quick.value >= 48}
          className="grid h-9 w-9 place-items-center rounded-full border border-neutral-300 disabled:opacity-40 dark:border-neutral-700"
        >
          <Plus size={15} />
        </button>
      </div>
    </div>
  );
}

/**
 * The cooking list: only the dishes this week asks you to cook. Days are a hint
 * rather than a schedule, because in practice dinner happens when it happens.
 * Marking a dish cooked writes the cook event and keeps every portion as a
 * leftover batch; the stepper then counts what is actually left in the fridge.
 */
export function CookList({
  entries,
  batches,
  today,
}: {
  entries: readonly PlanEntryView[];
  batches: readonly LeftoverOption[];
  today: string;
}) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  const cooks = entries
    .filter((entry) => entry.kind === "recipe" && entry.recipeId !== null)
    .filter((entry) => entry.status === "planned" || entry.status === "cooked")
    .sort((a, b) => a.day.localeCompare(b.day) || SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));

  const toCook = cooks.filter((entry) => entry.status === "planned");
  const cooked = cooks.filter((entry) => entry.status === "cooked");

  function batchFor(entry: PlanEntryView): LeftoverOption | undefined {
    if (entry.cookEventId === null) return undefined;
    return batches.find((batch) => batch.cookEventId === entry.cookEventId);
  }

  // cookEntry revalidates /plan/[week], and Next 16 renders the refreshed
  // current route in the action response. A follow-up router.refresh() races
  // that seeded navigation and can leave the router on a 404 until a reload.
  function markCooked(entry: PlanEntryView) {
    startTransition(async () => {
      const result = await cookEntry({ entryId: entry.id });
      setMessage(result.error ?? result.message ?? null);
    });
  }

  function skip(entry: PlanEntryView) {
    startTransition(async () => {
      const result = await skipPlanEntry(entry.id);
      setMessage(result.error ?? result.message ?? null);
    });
  }

  function card(entry: PlanEntryView) {
    const batch = entry.status === "cooked" ? batchFor(entry) : undefined;

    return (
      <li
        key={entry.id}
        className="rounded-xl border border-neutral-200 p-3 dark:border-neutral-800"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Link
              href={`/recipes/${entry.recipeId}?portions=${entry.portions}&entry=${entry.id}`}
              className="text-sm font-medium underline decoration-neutral-300 underline-offset-4 hover:decoration-neutral-500"
            >
              {entry.title}
            </Link>
            <p className="mt-0.5 text-xs text-neutral-500">
              {dayLabel(entry.day)} · <span className="capitalize">{entry.slot}</span> · makes{" "}
              {entry.portions} {entry.portions === 1 ? "portion" : "portions"}
            </p>
          </div>

          {entry.status === "planned" ? (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => skip(entry)}
                disabled={pending}
                className="flex items-center gap-1 rounded-lg border border-neutral-300 px-2.5 py-2 text-xs text-neutral-600 disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-300"
              >
                <SkipForward size={14} /> Skip
              </button>
              <button
                type="button"
                onClick={() => markCooked(entry)}
                disabled={pending}
                className="flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-2 text-xs font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
              >
                <Check size={14} /> Mark cooked
              </button>
            </div>
          ) : (
            <span className="flex shrink-0 items-center gap-1 rounded-full bg-neutral-100 px-2 py-1 text-xs text-neutral-600 dark:bg-neutral-900 dark:text-neutral-400">
              <Utensils size={12} /> Cooked
            </span>
          )}
        </div>

        {entry.status === "planned" && (
          <p className="mt-2 text-xs text-neutral-500">
            Cooking saves all {entry.portions} portion(s) as leftovers; use the stepper after you
            cook.
          </p>
        )}

        {entry.status === "planned" && entry.shortIngredients > 0 && (
          <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
            {entry.shortIngredients} ingredient(s) not fully reserved — the shopping list covers the
            gap.
          </p>
        )}

        {entry.status === "cooked" &&
          (batch ? (
            <LeftoverStepper batch={batch} today={today} onMessage={setMessage} />
          ) : (
            <p className="mt-2 text-xs text-neutral-500">
              Cooked, with no leftover batch recorded.
            </p>
          ))}
      </li>
    );
  }

  return (
    <div className="space-y-5">
      {message !== null && (
        <p className="rounded-lg bg-neutral-100 px-3 py-2 text-sm dark:bg-neutral-900">{message}</p>
      )}

      <section className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="text-xs font-medium tracking-wide text-neutral-500 uppercase">To cook</h2>
          <span className="text-xs text-neutral-500">{toCook.length} dish(es)</span>
        </div>
        {toCook.length === 0 ? (
          <p className="rounded-xl border border-dashed border-neutral-300 p-4 text-sm text-neutral-500 dark:border-neutral-700">
            Nothing left to cook this week. Add a meal on the plan board.
          </p>
        ) : (
          <ul className="space-y-2">{toCook.map(card)}</ul>
        )}
      </section>

      {cooked.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-xs font-medium tracking-wide text-neutral-500 uppercase">Cooked</h2>
          <ul className="space-y-2">{cooked.map(card)}</ul>
        </section>
      )}
    </div>
  );
}
