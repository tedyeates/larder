"use client";

import { ChevronLeft, ChevronRight, Minus, Plus, Timer, Volume2, X } from "lucide-react";
import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { portionFactor, scaleQuantity } from "@/domain/plan";
import { formatClock, scaleQuantitiesInText, stepTimerSeconds } from "@/domain/steps";
import { canSpeak, speak, stopSpeaking } from "@/lib/speech";

interface Step {
  readonly text: string;
  readonly timerMinutes?: number;
}

interface CookIngredient {
  readonly label: string;
  readonly quantity: number | null;
  readonly unit: string | null;
}

function formatAmount(value: number | null): string {
  if (value === null) return "";
  if (Math.abs(value) >= 100) return String(Math.round(value));
  return String(Math.round(value * 100) / 100);
}

interface RunningTimer {
  readonly label: string;
  readonly endsAt: number;
  readonly duration: number;
}

function beep(): void {
  try {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const context = new Ctor();
    const gain = context.createGain();
    gain.gain.value = 0.12;
    gain.connect(context.destination);

    for (let index = 0; index < 3; index += 1) {
      const start = context.currentTime + index * 0.45;
      const oscillator = context.createOscillator();
      oscillator.frequency.value = 880;
      oscillator.connect(gain);
      oscillator.start(start);
      oscillator.stop(start + 0.22);
    }
    window.setTimeout(() => {
      void context.close();
    }, 1800);
  } catch {
    // Audio is a nicety; a blocked context must not break the timer.
  }
}

/**
 * Cook mode: one step at a time, timers read from the text ("bake 20–25
 * minutes"), and a countdown that keeps running as you move between steps. The
 * page keeps the screen awake; this keeps the clock honest even when the tab is
 * throttled by comparing against the wall clock.
 */
export function RecipeCook({
  steps,
  initialCook = false,
  recipeServings,
  initialPortions,
  ingredients,
}: {
  steps: readonly Step[];
  initialCook?: boolean;
  recipeServings: number;
  initialPortions: number;
  ingredients: readonly CookIngredient[];
}) {
  const [cook, setCook] = useState(initialCook);
  const [portions, setPortions] = useState(initialPortions);
  const [index, setIndex] = useState(0);
  const [timer, setTimer] = useState<RunningTimer | null>(null);
  const [now, setNow] = useState(0);
  const [finished, setFinished] = useState(false);
  const [speechReady, setSpeechReady] = useState(false);

  useEffect(() => {
    setSpeechReady(canSpeak());
    return () => {
      stopSpeaking();
    };
  }, []);

  useEffect(() => {
    if (timer === null) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [timer]);

  useEffect(() => {
    if (timer === null || finished) return;
    if (timer.endsAt - now <= 0) {
      setFinished(true);
      beep();
      speak(`${timer.label} is done.`);
    }
  }, [timer, now, finished]);

  function startTimer(seconds: number, label: string) {
    const startedAt = Date.now();
    setNow(startedAt);
    setFinished(false);
    setTimer({ label, endsAt: startedAt + seconds * 1000, duration: seconds });
  }

  function extend() {
    if (timer === null) return;
    setFinished(false);
    setTimer({ ...timer, endsAt: Math.max(timer.endsAt, Date.now()) + 60_000 });
  }

  function read(text: string) {
    speak(text);
  }

  const current = steps[index];
  const remaining = timer === null ? 0 : Math.max(0, (timer.endsAt - now) / 1000);
  const factor = recipeServings > 0 ? portionFactor(portions, recipeServings) : 1;
  const scaled = portions !== recipeServings;
  const currentStepText = current ? scaleQuantitiesInText(current.text, factor) : "";

  const ingredientPanel = (
    <div className="mb-4 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-xs font-medium tracking-wide text-neutral-500 uppercase">
            Ingredients
          </h3>
          <p className="text-xs text-neutral-500">
            {scaled
              ? `${portions} servings (recipe makes ${recipeServings})`
              : `${recipeServings} servings`}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            aria-label="One fewer serving"
            onClick={() => setPortions((value) => Math.max(1, value - 1))}
            disabled={portions <= 1}
            className="grid h-8 w-8 place-items-center rounded-full border border-neutral-300 disabled:opacity-40 dark:border-neutral-700"
          >
            <Minus size={14} />
          </button>
          <span className="w-6 text-center text-sm font-semibold tabular-nums">{portions}</span>
          <button
            type="button"
            aria-label="One more serving"
            onClick={() => setPortions((value) => Math.min(48, value + 1))}
            disabled={portions >= 48}
            className="grid h-8 w-8 place-items-center rounded-full border border-neutral-300 disabled:opacity-40 dark:border-neutral-700"
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      <ul className="mt-2 space-y-1 text-sm">
        {ingredients.map((ingredient) => (
          <li
            key={`${ingredient.label}-${ingredient.quantity ?? "x"}-${ingredient.unit ?? ""}`}
            className="flex items-baseline justify-between gap-3"
          >
            <span className="min-w-0">{ingredient.label}</span>
            {ingredient.quantity !== null && ingredient.unit !== null && (
              <span className="shrink-0 tabular-nums text-neutral-600 dark:text-neutral-300">
                {formatAmount(scaleQuantity(ingredient.quantity, factor))} {ingredient.unit}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );

  if (steps.length === 0) {
    return (
      <section>
        {cook && ingredientPanel}
        <p className="text-sm text-neutral-500">No steps recorded yet.</p>
      </section>
    );
  }

  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium tracking-wide text-neutral-500 uppercase">Method</h2>
        <button
          type="button"
          onClick={() => {
            setCook((value) => !value);
            setIndex(0);
          }}
          className="rounded-lg border border-neutral-300 px-2.5 py-1 text-xs text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
        >
          {cook ? "Exit cook mode" : "Start cooking"}
        </button>
      </div>

      {cook && ingredientPanel}

      {cook && current ? (
        <div className="space-y-4 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
          <div className="flex items-center justify-between text-xs text-neutral-500">
            <span>
              Step {index + 1} of {steps.length}
            </span>
            <div className="flex gap-2">
              {speechReady && (
                <button
                  type="button"
                  onClick={() => read(currentStepText)}
                  aria-label="Read this step aloud"
                  className="rounded-md border border-neutral-300 p-1.5 dark:border-neutral-700"
                >
                  <Volume2 size={14} />
                </button>
              )}
              {(() => {
                const seconds = stepTimerSeconds(current.text, current.timerMinutes);
                return seconds === null ? null : (
                  <button
                    type="button"
                    onClick={() => startTimer(seconds, `Step ${index + 1}`)}
                    className="flex items-center gap-1 rounded-md border border-neutral-300 px-2 py-1 dark:border-neutral-700"
                  >
                    <Timer size={14} /> {formatClock(seconds)}
                  </button>
                );
              })()}
            </div>
          </div>

          <div className="prose prose-lg max-w-none text-neutral-900 dark:prose-invert dark:text-neutral-100">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{currentStepText}</ReactMarkdown>
          </div>

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setIndex((value) => Math.max(0, value - 1))}
              disabled={index === 0}
              className="flex items-center gap-1 rounded-lg border border-neutral-300 px-3 py-2 text-sm disabled:opacity-40 dark:border-neutral-700"
            >
              <ChevronLeft size={16} /> Back
            </button>
            {index === steps.length - 1 ? (
              <button
                type="button"
                onClick={() => setCook(false)}
                className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
              >
                Done
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setIndex((value) => Math.min(steps.length - 1, value + 1))}
                className="flex items-center gap-1 rounded-lg bg-neutral-900 px-3 py-2 text-sm font-medium text-white dark:bg-white dark:text-neutral-900"
              >
                Next <ChevronRight size={16} />
              </button>
            )}
          </div>
        </div>
      ) : (
        <ol className="space-y-4">
          {steps.map((step, stepIndex) => {
            const seconds = stepTimerSeconds(step.text, step.timerMinutes);
            const stepText = scaleQuantitiesInText(step.text, factor);
            return (
              <li key={`${step.text}-${step.timerMinutes ?? ""}`} className="flex gap-3">
                <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-neutral-900 text-xs font-medium text-white dark:bg-white dark:text-neutral-900">
                  {stepIndex + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="prose prose-sm max-w-none text-neutral-800 dark:prose-invert dark:text-neutral-200">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{stepText}</ReactMarkdown>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {seconds !== null && (
                      <button
                        type="button"
                        onClick={() => startTimer(seconds, `Step ${stepIndex + 1}`)}
                        className="flex items-center gap-1 rounded-md border border-neutral-300 px-2 py-1 text-xs text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
                      >
                        <Timer size={13} /> Start {formatClock(seconds)}
                      </button>
                    )}
                    {speechReady && (
                      <button
                        type="button"
                        onClick={() => read(stepText)}
                        className="flex items-center gap-1 rounded-md border border-neutral-300 px-2 py-1 text-xs text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
                      >
                        <Volume2 size={13} /> Read aloud
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {timer !== null && (
        <div className="fixed inset-x-0 bottom-16 z-40 mx-auto w-full max-w-md px-4">
          <div
            aria-live="polite"
            className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2 shadow-lg ${
              finished
                ? "border-amber-400 bg-amber-50 dark:border-amber-700 dark:bg-amber-950"
                : "border-neutral-300 bg-white dark:border-neutral-700 dark:bg-neutral-900"
            }`}
          >
            <div className="min-w-0">
              <p className="truncate text-xs text-neutral-500">{timer.label}</p>
              <p className="text-lg font-semibold tabular-nums">
                {finished ? "Done" : formatClock(remaining)}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={extend}
                className="rounded-md border border-neutral-300 px-2 py-1 text-xs text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
              >
                +1 min
              </button>
              <button
                type="button"
                onClick={() => {
                  setTimer(null);
                  setFinished(false);
                }}
                aria-label="Stop timer"
                className="rounded-md border border-neutral-300 p-1.5 text-neutral-600 dark:border-neutral-700 dark:text-neutral-300"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
