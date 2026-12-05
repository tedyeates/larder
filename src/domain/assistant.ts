/**
 * The cook-mode assistant is asked for JSON, but models drift: they wrap it in a
 * fence, add a sentence first, or forget a field. This parser keeps the useful
 * half and never trusts a field it cannot validate.
 */

export interface RecipeSuggestion {
  readonly title?: string;
  readonly servings?: number;
  readonly steps?: readonly string[];
  readonly aiNotes?: string | null;
}

export interface AssistantReply {
  readonly reply: string;
  readonly recipe: RecipeSuggestion | null;
}

export function parseAssistantReply(raw: string): AssistantReply {
  const candidate = jsonObjectIn(raw);
  if (candidate !== null) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed !== null && typeof parsed === "object") {
        const record = parsed as Record<string, unknown>;
        const reply = typeof record.reply === "string" ? record.reply.trim() : "";
        const recipe = sanitizeRecipe(record.recipe);
        if (reply !== "" || recipe !== null) return { reply, recipe };
      }
    } catch {
      // A malformed object is just prose; fall through.
    }
  }
  return { reply: raw.trim(), recipe: null };
}

function jsonObjectIn(raw: string): string | null {
  const text = raw.trim();
  if (text.startsWith("{") && text.endsWith("}")) return text;

  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  return text.slice(start, end + 1);
}

function sanitizeRecipe(value: unknown): RecipeSuggestion | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;

  const title =
    typeof record.title === "string" && record.title.trim() !== ""
      ? record.title.trim().slice(0, 120)
      : undefined;

  const servings =
    typeof record.servings === "number" &&
    Number.isInteger(record.servings) &&
    record.servings >= 1 &&
    record.servings <= 24
      ? record.servings
      : undefined;

  const steps = sanitizeSteps(record.steps);
  const aiNotes =
    typeof record.aiNotes === "string"
      ? record.aiNotes.trim() === ""
        ? null
        : record.aiNotes.trim().slice(0, 4000)
      : record.aiNotes === null
        ? null
        : undefined;

  if (
    title === undefined &&
    servings === undefined &&
    steps === undefined &&
    aiNotes === undefined
  ) {
    return null;
  }

  return { title, servings, steps, aiNotes };
}

function sanitizeSteps(value: unknown): string[] | undefined {
  if (typeof value === "string") {
    const lines = value
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    return lines.length > 0 ? lines.slice(0, 60) : undefined;
  }
  if (!Array.isArray(value)) return undefined;

  const lines = value
    .filter((line): line is string => typeof line === "string")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .slice(0, 60);
  return lines.length > 0 ? lines : undefined;
}
