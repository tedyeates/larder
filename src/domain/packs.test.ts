import { describe, expect, it } from "vitest";
import { packNote, roundUpToPacks } from "./packs";

describe("roundUpToPacks", () => {
  it("rounds a shortfall up to whole packs", () => {
    expect(roundUpToPacks(600, 500)).toBe(2);
    expect(roundUpToPacks(1000, 500)).toBe(2);
    expect(roundUpToPacks(1, 500)).toBe(1);
    expect(roundUpToPacks(0.3, 0.1)).toBe(3);
  });

  it("returns zero for unusable input", () => {
    expect(roundUpToPacks(0, 500)).toBe(0);
    expect(roundUpToPacks(-10, 500)).toBe(0);
    expect(roundUpToPacks(500, 0)).toBe(0);
  });
});

describe("packNote", () => {
  it("reads like a shopping note", () => {
    expect(packNote(2, { size: 500, unit: "g" })).toBe("2 × 500 g");
    expect(packNote(1, { size: 0.5, unit: "l" })).toBe("1 × 0.5 l");
  });
});
