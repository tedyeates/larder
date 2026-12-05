import { describe, expect, it } from "vitest";
import { defaultPantryStep, pantryStepOptions } from "./pantry-step";

describe("defaultPantryStep", () => {
  it("moves 10 g or 10 ml for measured ingredients", () => {
    expect(defaultPantryStep("g")).toBe(10);
    expect(defaultPantryStep("kg")).toBe(10);
    expect(defaultPantryStep("ml")).toBe(10);
    expect(defaultPantryStep("l")).toBe(10);
  });

  it("moves one at a time for counted ingredients", () => {
    expect(defaultPantryStep("each")).toBe(1);
    expect(defaultPantryStep("can")).toBe(1);
    expect(defaultPantryStep("pack")).toBe(1);
  });
});

describe("pantryStepOptions", () => {
  it("offers a spread of weights and volumes", () => {
    expect(pantryStepOptions("g")).toContain(10);
    expect(pantryStepOptions("g")).toContain(500);
    expect(pantryStepOptions("ml")).toContain(250);
  });

  it("offers whole counts", () => {
    expect([...pantryStepOptions("each")]).toEqual([1, 2, 3, 5, 10]);
  });
});
