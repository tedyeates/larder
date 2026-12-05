import { describe, expect, it } from "vitest";
import { extractTimerMinutes, formatClock, stepTimerSeconds } from "./steps";

describe("extractTimerMinutes", () => {
  it("finds ordinary cooking durations", () => {
    expect(extractTimerMinutes("Bake at 190C for 20 minutes each side.")).toBe(20);
    expect(extractTimerMinutes("Simmer for 1 hour.")).toBe(60);
    expect(extractTimerMinutes("Simmer 1 hr 30 min, stirring now and then.")).toBe(90);
    expect(extractTimerMinutes("Rest for 45m.")).toBe(45);
  });

  it("takes the longer end of a range", () => {
    expect(extractTimerMinutes("Roast for 20–25 minutes.")).toBe(25);
    expect(extractTimerMinutes("Roast for 20 to 25 minutes.")).toBe(25);
  });

  it("prefers an explicit timer tag", () => {
    expect(extractTimerMinutes("Bake until golden. [timer: 18]")).toBe(18);
  });

  it("does not mistake temperatures or amounts for time", () => {
    expect(extractTimerMinutes("Heat the oven to 190C.")).toBeNull();
    expect(extractTimerMinutes("Add 2 cloves of garlic.")).toBeNull();
    expect(extractTimerMinutes("Stir in 1 tbsp of oil.")).toBeNull();
  });

  it("caps absurd values at a day", () => {
    expect(extractTimerMinutes("Leave for 100 hours.")).toBe(1440);
  });
});

describe("stepTimerSeconds", () => {
  it("uses a stored duration when present", () => {
    expect(stepTimerSeconds("Bake for 20 minutes.", 25)).toBe(25 * 60);
    expect(stepTimerSeconds("Bake for 20 minutes.")).toBe(20 * 60);
    expect(stepTimerSeconds("Season to taste.")).toBeNull();
  });
});

describe("formatClock", () => {
  it("formats minutes and hours", () => {
    expect(formatClock(20 * 60)).toBe("20:00");
    expect(formatClock(65)).toBe("01:05");
    expect(formatClock(3900)).toBe("1:05:00");
    expect(formatClock(-5)).toBe("00:00");
  });
});
