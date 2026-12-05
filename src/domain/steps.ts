/**
 * Finds the timer hiding in a recipe step. Cooking instructions are written for
 * humans ("bake for 20–25 minutes"), so we read the number the way a cook would:
 * the upper end of a range, hours plus minutes, or an explicit `[timer: 25]`.
 */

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
