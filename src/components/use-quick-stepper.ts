"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export interface QuickStepResult {
  readonly error?: string;
  readonly message?: string;
  /** The value the server actually stored when it differs from the target. */
  readonly value?: number;
}

export interface QuickStepperOptions {
  /** The value from the last server render. */
  readonly value: number;
  readonly min?: number;
  readonly max?: number;
  /**
   * Persist one coalesced change. `previous` is the last value the server
   * acknowledged, so a caller that speaks in deltas can send `next - previous`.
   */
  readonly commit: (next: number, previous: number) => Promise<QuickStepResult | undefined>;
  /** How long to gather a burst of taps before sending it, in milliseconds. */
  readonly settleMs?: number;
}

export interface QuickStepper {
  /** The value to show while changes are still in flight. */
  readonly value: number;
  /** True from the first tap until every tap has reached the server. */
  readonly pending: boolean;
  readonly message: string | null;
  /** Move by a signed amount, clamped to the allowed range. */
  readonly step: (delta: number) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Optimistic stepper for rapid taps.
 *
 * Taps update the displayed value immediately and collect into one change.
 * While a request is in flight more taps keep collecting, and the next request
 * sends only the latest target, so mashing + never queues a request per tap.
 */
export function useQuickStepper({
  value,
  min = Number.NEGATIVE_INFINITY,
  max = Number.POSITIVE_INFINITY,
  commit,
  settleMs = 120,
}: QuickStepperOptions): QuickStepper {
  const [optimistic, setOptimistic] = useState(value);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const target = useRef(value);
  const committed = useRef(value);
  const serverValue = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  const commitRef = useRef(commit);
  commitRef.current = commit;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  // Adopt a refreshed server value only when no local change is waiting. While
  // taps are in flight the optimistic target stays in charge.
  useEffect(() => {
    serverValue.current = value;
    if (!busy.current && timer.current === null) {
      committed.current = value;
      target.current = value;
      setOptimistic(value);
    }
  }, [value]);

  const drain = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setPending(true);

    try {
      while (mounted.current && target.current !== committed.current) {
        const next = target.current;
        const previous = committed.current;

        let result: QuickStepResult | undefined;
        try {
          result = await commitRef.current(next, previous);
        } catch {
          result = { error: "Could not save that change. Try again." };
        }
        if (!mounted.current) return;

        if (result?.error !== undefined) {
          setMessage(result.error);
          const fallback = serverValue.current;
          committed.current = fallback;
          target.current = fallback;
          setOptimistic(fallback);
          break;
        }

        const applied = result?.value ?? next;
        committed.current = applied;
        setMessage(result?.message ?? null);

        // If the user has not moved on, show exactly what the server stored.
        if (target.current === next && applied !== next) {
          target.current = applied;
          setOptimistic(applied);
        }
      }
    } finally {
      busy.current = false;
      if (mounted.current) {
        if (target.current === committed.current) setPending(false);
        else void drain();
      }
    }
  }, []);

  const step = useCallback(
    (delta: number) => {
      const next = clamp(target.current + delta, min, max);
      if (next === target.current) return;

      target.current = next;
      setOptimistic(next);
      setPending(true);

      if (busy.current) return;
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        void drain();
      }, settleMs);
    },
    [drain, max, min, settleMs],
  );

  return { value: optimistic, pending, message, step };
}
