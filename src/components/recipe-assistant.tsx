"use client";

import { Check, Send, Volume2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { applyRecipeSuggestion } from "@/actions/recipes";
import type { RecipeSuggestion } from "@/domain/assistant";
import { canSpeak, speak } from "@/lib/speech";

interface ChatMessage {
  readonly role: "user" | "assistant";
  readonly content: string;
}

interface AssistantResponse {
  readonly reply?: string;
  readonly recipe?: RecipeSuggestion | null;
  readonly error?: string;
}

const QUICK_PROMPTS = [
  "What can I prep while this cooks?",
  "How do I know it is done?",
  "Make it milder",
  "Read the next step",
];

/**
 * A cook-side chat that can also change the recipe: the model returns a short
 * reply plus an optional structured edit, and nothing is written until the cook
 * presses Apply. Read-aloud uses the browser, so it works with or without a
 * model configured.
 */
export function RecipeAssistant({
  recipeId,
  title,
}: {
  recipeId: string;
  title: string;
}) {
  const router = useRouter();
  const [messages, setMessages] = useState<readonly ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);
  const [suggestion, setSuggestion] = useState<RecipeSuggestion | null>(null);
  const [applied, setApplied] = useState<string | null>(null);
  const [applying, startApplying] = useTransition();
  const [speechReady, setSpeechReady] = useState(false);
  const [readReplies, setReadReplies] = useState(false);

  useEffect(() => {
    setSpeechReady(canSpeak());
  }, []);

  async function send(text: string) {
    const question = text.trim();
    if (question === "" || sending) return;

    const next = [...messages, { role: "user" as const, content: question }];
    setMessages(next);
    setInput("");
    setError(null);
    setApplied(null);
    setSending(true);

    try {
      const response = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipeId, messages: next }),
      });

      const payload = (await response.json().catch(() => ({}))) as AssistantResponse;

      if (response.status === 503) {
        setNotConfigured(true);
        setError(
          "The assistant has no model configured. Set LARDER_AI_BASE_URL, LARDER_AI_API_KEY and LARDER_AI_MODEL.",
        );
        setMessages(next);
        return;
      }
      if (!response.ok) {
        setError(payload.error ?? "The assistant could not answer just now.");
        return;
      }

      const reply = payload.reply?.trim() || "…";
      setMessages([...next, { role: "assistant", content: reply }]);
      if (payload.recipe) setSuggestion(payload.recipe);
      if (readReplies) speak(reply);
    } catch {
      setError("The assistant could not be reached.");
    } finally {
      setSending(false);
    }
  }

  function apply() {
    if (!suggestion) return;
    startApplying(async () => {
      const result = await applyRecipeSuggestion({
        recipeId,
        ...(suggestion.title === undefined ? {} : { title: suggestion.title }),
        ...(suggestion.servings === undefined ? {} : { servings: suggestion.servings }),
        ...(suggestion.steps === undefined ? {} : { steps: [...suggestion.steps] }),
        ...(suggestion.aiNotes === undefined ? {} : { aiNotes: suggestion.aiNotes }),
      });
      if (result.error) {
        setError(result.error);
        return;
      }
      setApplied(result.message ?? "Recipe updated.");
      setSuggestion(null);
      router.refresh();
    });
  }

  return (
    <section className="mt-10 space-y-3 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium">Ask the cook</h2>
          <p className="text-xs text-neutral-500">
            Questions about {title}, or ask for a change. Nothing is saved until you apply it.
          </p>
        </div>
        {speechReady && (
          <label className="flex items-center gap-2 text-xs text-neutral-500">
            <input
              type="checkbox"
              checked={readReplies}
              onChange={(event) => setReadReplies(event.target.checked)}
              className="h-4 w-4 accent-neutral-900 dark:accent-neutral-100"
            />
            Read answers aloud
          </label>
        )}
      </div>

      {messages.length > 0 && (
        <ul className="max-h-80 space-y-2 overflow-y-auto pr-1">
          {messages.map((message, index) => (
            <li
              key={`${message.role}-${index}`}
              className={`rounded-lg px-3 py-2 text-sm ${
                message.role === "user"
                  ? "ml-8 bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
                  : "mr-8 bg-neutral-100 text-neutral-800 dark:bg-neutral-900 dark:text-neutral-200"
              }`}
            >
              <p className="whitespace-pre-line">{message.content}</p>
              {speechReady && message.role === "assistant" && (
                <button
                  type="button"
                  onClick={() => speak(message.content)}
                  className="mt-1 flex items-center gap-1 text-xs opacity-70"
                >
                  <Volume2 size={12} /> Read aloud
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {suggestion !== null && (
        <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950">
          <p className="font-medium">Suggested recipe change</p>
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-amber-900 dark:text-amber-200">
            {suggestion.title !== undefined && <li>New title: {suggestion.title}</li>}
            {suggestion.servings !== undefined && <li>{suggestion.servings} servings</li>}
            {suggestion.steps !== undefined && (
              <li>{suggestion.steps.length} step(s) rewritten</li>
            )}
            {suggestion.aiNotes !== undefined && <li>Update the planning note</li>}
          </ul>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={apply}
              disabled={applying}
              className="flex items-center gap-1 rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
            >
              <Check size={13} /> {applying ? "Applying…" : "Apply to recipe"}
            </button>
            <button
              type="button"
              onClick={() => setSuggestion(null)}
              className="flex items-center gap-1 rounded-md border border-amber-400 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-700 dark:text-amber-200"
            >
              <X size={13} /> Dismiss
            </button>
          </div>
        </div>
      )}

      {applied !== null && (
        <p className="rounded-lg bg-neutral-100 px-3 py-2 text-xs dark:bg-neutral-900">{applied}</p>
      )}

      {error !== null && (
        <p role="alert" className="text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}

      {notConfigured && (
        <div className="rounded-lg border border-neutral-300 p-3 text-xs text-neutral-600 dark:border-neutral-700 dark:text-neutral-300">
          <p className="font-medium">Use the local buttons meanwhile</p>
          <p className="mt-1">
            “Read aloud” and the step timers work without a model. To enable questions, add an
            OpenAI-compatible endpoint to the environment.
          </p>
        </div>
      )}

      <div className="flex flex-wrap gap-1.5">
        {QUICK_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            type="button"
            onClick={() => void send(prompt)}
            disabled={sending}
            className="rounded-full border border-neutral-300 px-2.5 py-1 text-xs text-neutral-600 disabled:opacity-40 dark:border-neutral-700 dark:text-neutral-300"
          >
            {prompt}
          </button>
        ))}
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void send(input);
        }}
        className="flex gap-2"
      >
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Ask about this recipe…"
          aria-label="Ask the cook"
          className="min-w-0 flex-1 rounded-lg border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
        />
        <button
          type="submit"
          disabled={sending || input.trim() === ""}
          className="flex items-center gap-1 rounded-lg bg-neutral-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
        >
          <Send size={14} /> {sending ? "…" : "Ask"}
        </button>
      </form>
    </section>
  );
}
