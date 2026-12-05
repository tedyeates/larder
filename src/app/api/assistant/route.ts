import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/db";
import { ingredients, recipeIngredients, recipes } from "@/db/schema";
import { parseAssistantReply } from "@/domain/assistant";
import { auth } from "@/lib/auth/server";
import { getOrCreateAppUser } from "@/lib/users";

export const runtime = "nodejs";
export const maxDuration = 60;

const bodyInput = z.object({
  recipeId: z.uuid(),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(4000),
      }),
    )
    .min(1)
    .max(20),
});

interface ChatResponse {
  readonly choices?: readonly {
    readonly message?: { readonly content?: string };
  }[];
}

/**
 * Cook-side assistant. The web app stays usable without it: if the three
 * environment variables are missing this returns 503 and the UI falls back to
 * read-aloud and timers. The model only ever proposes; applying is a separate,
 * authenticated server action.
 */
export async function POST(request: Request) {
  const { data: session } = await auth.getSession();
  if (!session?.user) {
    return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  }

  const baseUrl = process.env.LARDER_AI_BASE_URL?.trim();
  const apiKey = process.env.LARDER_AI_API_KEY?.trim();
  const model = process.env.LARDER_AI_MODEL?.trim();
  if (!baseUrl || !apiKey || !model) {
    return NextResponse.json(
      { error: "assistant_not_configured" },
      { status: 503 },
    );
  }

  const parsed = bodyInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "That question was malformed." }, { status: 400 });
  }

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  const [recipe] = await db
    .select()
    .from(recipes)
    .where(and(eq(recipes.id, parsed.data.recipeId), eq(recipes.userId, user.id)))
    .limit(1);
  if (!recipe) {
    return NextResponse.json({ error: "That recipe isn't yours." }, { status: 404 });
  }

  const lines = await db
    .select({
      quantity: recipeIngredients.quantity,
      unit: recipeIngredients.unit,
      name: ingredients.name,
      note: recipeIngredients.note,
      optional: recipeIngredients.isOptional,
    })
    .from(recipeIngredients)
    .leftJoin(ingredients, eq(recipeIngredients.ingredientId, ingredients.id))
    .where(eq(recipeIngredients.recipeId, recipe.id))
    .orderBy(recipeIngredients.sortOrder);

  const context = {
    title: recipe.title,
    servings: recipe.servings,
    ai_notes: recipe.aiNotes,
    steps: recipe.steps.map((step) => step.text),
    ingredients: lines.map((line) => ({
      amount: line.quantity === null ? null : `${line.quantity} ${line.unit ?? ""}`.trim(),
      name: line.name,
      note: line.note,
      optional: line.optional,
    })),
  };

  const system = `You are the cook-side assistant inside Larder, a pantry and recipe app.
The cook is looking at this recipe:
${JSON.stringify(context)}

Answer briefly and practically. You may propose a change to the recipe when asked.
Return ONLY a JSON object with this shape:
{"reply": "one short answer, under 80 words", "recipe": {"title"?: string, "servings"?: number, "steps"?: string[], "aiNotes"?: string | null}}

Rules:
- Include "recipe" only when the cook asks for a change to the recipe; otherwise omit it or use null.
- "steps" replaces the whole method: markdown, one step per array entry. Preserve sensible detail.
- Never invent ingredient amounts and never change the ingredient list; if a change needs different ingredients, say so in "reply".
- Do not guess food-safety times. Say when you are unsure.
- No markdown code fences around the JSON.`;

  const endpoint = baseUrl.endsWith("/chat/completions")
    ? baseUrl
    : `${baseUrl.replace(/\/+$/, "")}/chat/completions`;

  const messages = [
    { role: "system" as const, content: system },
    ...parsed.data.messages.slice(-12).map((message) => ({
      role: message.role,
      content: message.content,
    })),
  ];

  async function callModel(withJsonMode: boolean): Promise<Response> {
    return fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.4,
        ...(withJsonMode ? { response_format: { type: "json_object" } } : {}),
      }),
      signal: AbortSignal.timeout(30_000),
    });
  }

  let response: Response;
  try {
    response = await callModel(true);
    // Not every OpenAI-compatible endpoint supports JSON mode; ask again plainly.
    if (response.status === 400 || response.status === 422) {
      response = await callModel(false);
    }
  } catch {
    return NextResponse.json(
      { error: "The assistant could not be reached. Check the endpoint and key." },
      { status: 502 },
    );
  }

  if (!response.ok) {
    return NextResponse.json(
      { error: "The assistant returned an error. Try again." },
      { status: 502 },
    );
  }

  const data = (await response.json().catch(() => null)) as ChatResponse | null;
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim() === "") {
    return NextResponse.json({ error: "The assistant sent an empty answer." }, { status: 502 });
  }

  return NextResponse.json(parseAssistantReply(content));
}
