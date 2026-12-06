import { describe, expect, it } from "vitest";
import { preferredBuyAmount } from "./buying";

const base = {
  lastBuySize: null,
  lastBuyUnit: null,
  defaultBuySize: null,
  defaultBuyUnit: null,
};

describe("preferredBuyAmount", () => {
  it("repeats the last amount bought", () => {
    expect(
      preferredBuyAmount({
        ...base,
        lastBuySize: 3,
        lastBuyUnit: "each",
        defaultBuySize: 500,
        defaultBuyUnit: "g",
      }),
    ).toEqual({ size: 3, unit: "each" });
  });

  it("falls back to the configured pack size", () => {
    expect(preferredBuyAmount({ ...base, defaultBuySize: 500, defaultBuyUnit: "g" })).toEqual({
      size: 500,
      unit: "g",
    });
  });

  it("returns null when there is nothing to prefer", () => {
    expect(preferredBuyAmount(base)).toBeNull();
  });

  it("ignores zero or negative amounts", () => {
    expect(preferredBuyAmount({ ...base, lastBuySize: 0, defaultBuySize: -1 })).toBeNull();
  });
});
