/**
 * Finds the timer hiding in a recipe step. Cooking instructions are written for
 * humans ("bake for 20–25 minutes"), so we read the number the way a cook would:
 * the upper end of a range, hours plus minutes, or an explicit `[timer: 25]`.
 */

import { roundAmount, UNIT_ALIASES, UNITS } from "./units";

const MAX_MINUTES = 24 * 60;

const EXPLICIT = /\[timer:\s*(\d+(?:\.\d+)?)\s*\]/i;
const HOURS = /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/i;
const MINUTES = /(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)\b/i;

/**
 * Minutes named by a step, or null when the step gives no duration. Ranges use
 * the longer end (`20–25 minutes` → 25), which is the safer timer to set.
 */
export function extractTimerMinutes(text: string): number | null {
  const explicit = EXPLICIT.exec(text);
  if (explicit) return clamp(Math.round(Number(explicit[1])));

  let total = 0;
  const hours = HOURS.exec(text);
  if (hours) total += Number(hours[1]) * 60;
  const minutes = MINUTES.exec(text);
  if (minutes) total += Number(minutes[1]);

  if (total <= 0) return null;
  return clamp(Math.round(total));
}

/** Seconds to count down for a step, preferring a stored value over parsed text. */
export function stepTimerSeconds(text: string, timerMinutes?: number | null): number | null {
  const minutes = timerMinutes ?? extractTimerMinutes(text);
  if (minutes === null || !(minutes > 0)) return null;
  return minutes * 60;
}

/** `20:00`, or `1:05:00` once there is an hour on the clock. */
export function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

function clamp(minutes: number): number {
  return Math.min(MAX_MINUTES, Math.max(1, minutes));
}

/** Units a cook writes beside an amount in method text. */
const SCALE_UNIT_NAMES = [...new Set([...Object.keys(UNITS), ...Object.keys(UNIT_ALIASES)])].sort(
  (a, b) => b.length - a.length,
);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const UNIT_PATTERN = SCALE_UNIT_NAMES.map(escapeRegExp).join("|");
const UNICODE_FRACTION =
  "[\\u00BC\\u00BD\\u00BE\\u2153\\u2154\\u2155\\u2156\\u2157\\u2158\\u2159\\u215A\\u215B\\u215C\\u215D\\u215E]";
const NUMBER_PATTERN = `(?:\\d+\\s+\\d+\\s*\\/\\s*\\d+|(?:\\d+\\s*)?${UNICODE_FRACTION}|\\d+\\s*\\/\\s*\\d+|\\d+(?:\\.\\d+)?)`;
const AMOUNT_IN_TEXT = new RegExp(
  `(${NUMBER_PATTERN})(?:(\\s*(?:-|\\u2013|\\u2014|\\bto\\b)\\s*)(${NUMBER_PATTERN}))?(\\s*)(${UNIT_PATTERN})\\b`,
  "gi",
);

const UNICODE_FRACTIONS: Readonly<Record<string, number>> = {
  "\u00BC": 1 / 4,
  "\u00BD": 1 / 2,
  "\u00BE": 3 / 4,
  "\u2153": 1 / 3,
  "\u2154": 2 / 3,
  "\u2155": 1 / 5,
  "\u2156": 2 / 5,
  "\u2157": 3 / 5,
  "\u2158": 4 / 5,
  "\u2159": 1 / 6,
  "\u215A": 5 / 6,
  "\u215B": 1 / 8,
  "\u215C": 3 / 8,
  "\u215D": 5 / 8,
  "\u215E": 7 / 8,
};

function parseAmount(token: string): number | null {
  const text = token.trim();
  const fractionChar = text.at(-1) ?? "";
  const fractionValue = UNICODE_FRACTIONS[fractionChar];
  if (fractionValue !== undefined) {
    const whole = text.slice(0, -1).trim();
    const wholeValue = whole === "" ? 0 : Number(whole);
    if (!Number.isFinite(wholeValue)) return null;
    return wholeValue + fractionValue;
  }
  const mixed = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(text);
  if (mixed) {
    const denominator = Number(mixed[3]);
    if (denominator === 0) return null;
    return Number(mixed[1]) + Number(mixed[2]) / denominator;
  }
  const fraction = /^(\d+)\s*\/\s*(\d+)$/.exec(text);
  if (fraction) {
    const denominator = Number(fraction[2]);
    if (denominator === 0) return null;
    return Number(fraction[1]) / denominator;
  }
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function formatAmount(value: number): string {
  if (Math.abs(value) >= 100) return String(Math.round(value));
  return String(roundAmount(Number(value.toFixed(2))));
}

/**
 * Scale cooking amounts written into a method step, e.g. "Add 200 g rice" when
 * the cook changes servings. Only numbers attached to a known cooking unit are
 * touched; durations, temperatures and step numbers are left alone.
 */
export function scaleQuantitiesInText(text: string, factor: number): string {
  if (factor === 1 || !Number.isFinite(factor) || factor <= 0) return text;

  return text.replace(
    AMOUNT_IN_TEXT,
    (
      _match,
      first: string,
      separator: string | undefined,
      second: string | undefined,
      spacing: string,
      unit: string,
    ) => {
      const firstValue = parseAmount(first);
      if (firstValue === null) return _match;
      const scaledFirst = formatAmount(firstValue * factor);
      if (second === undefined) return `${scaledFirst}${spacing}${unit}`;
      const secondValue = parseAmount(second);
      if (secondValue === null) return _match;
      return `${scaledFirst}${separator ?? ""}${formatAmount(secondValue * factor)}${spacing}${unit}`;
    },
  );
}
