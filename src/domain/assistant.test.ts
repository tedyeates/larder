import { describe, expect, it } from "vitest";
import { parseAssistantReply } from "./assistant";

describe("parseAssistantReply", () => {
  it("reads the requested JSON shape", () => {
    const reply = parseAssistantReply(
      JSON.stringify({
        reply: "Add the cream now.",
        recipe: { steps: ["Fry the onion.", "Add the cream."], servings: 4 },
      }),
    );
    expect(reply.reply).toBe("Add the cream now.");
    expect(reply.recipe).toEqual({ steps: ["Fry the onion.", "Add the cream."], servings: 4 });
  });

  it("survives a fenced answer with prose around it", () => {
    const raw = 'Sure — here you go:\n```json\n{"reply":"Use less chilli.","recipe":{"aiNotes":"Mild"}}\n```';
    const reply = parseAssistantReply(raw);
    expect(reply.reply).toBe("Use less chilli.");
    expect(reply.recipe?.aiNotes).toBe("Mild");
  });

  it("falls back to prose when there is no JSON", () => {
    const reply = parseAssistantReply("It is done when the juices run clear.");
    expect(reply.reply).toBe("It is done when the juices run clear.");
    expect(reply.recipe).toBeNull();
  });

  it("drops a recipe block with nothing valid in it", () => {
    const reply = parseAssistantReply(
      JSON.stringify({ reply: "Hmm.", recipe: { servings: 999, title: 42 } }),
    );
    expect(reply.recipe).toBeNull();
  });

  it("accepts steps as a newline string and clamps the title", () => {
    const reply = parseAssistantReply(
      JSON.stringify({ reply: "", recipe: { title: "x".repeat(200), steps: "One\n\nTwo" } }),
    );
    expect(reply.recipe?.title).toHaveLength(120);
    expect(reply.recipe?.steps).toEqual(["One", "Two"]);
  });
});
