import { describe, expect, it } from "vitest";
import { allocateReservations, type ReservationClaim } from "./reservations";

function claim(entryId: string, requirements: Record<string, number>): ReservationClaim {
  return { entryId, requirements: new Map(Object.entries(requirements)) };
}

describe("allocateReservations", () => {
  it("gives the first meal its full need and leaves the rest to the next", () => {
    const allocations = allocateReservations(
      [claim("monday", { rice: 300 }), claim("tuesday", { rice: 300 })],
      new Map([["rice", 500]]),
    );

    expect(allocations).toEqual([
      { entryId: "monday", ingredientId: "rice", required: 300, reserved: 300 },
      { entryId: "tuesday", ingredientId: "rice", required: 300, reserved: 200 },
    ]);
  });

  it("reserves nothing once the pantry is fully claimed", () => {
    const allocations = allocateReservations(
      [claim("first", { rice: 500 }), claim("second", { rice: 200 })],
      new Map([["rice", 500]]),
    );

    expect(allocations[1]).toEqual({
      entryId: "second",
      ingredientId: "rice",
      required: 200,
      reserved: 0,
    });
  });

  it("keeps ingredients independent", () => {
    const allocations = allocateReservations(
      [claim("one", { rice: 100, beans: 50 }), claim("two", { rice: 50, beans: 100 })],
      new Map([
        ["rice", 120],
        ["beans", 80],
      ]),
    );

    expect(allocations).toEqual([
      { entryId: "one", ingredientId: "rice", required: 100, reserved: 100 },
      { entryId: "one", ingredientId: "beans", required: 50, reserved: 50 },
      { entryId: "two", ingredientId: "rice", required: 50, reserved: 20 },
      { entryId: "two", ingredientId: "beans", required: 100, reserved: 30 },
    ]);
  });

  it("treats missing or negative stock as zero", () => {
    const allocations = allocateReservations(
      [claim("one", { rice: 100, beans: 100 })],
      new Map([
        ["rice", -20],
        ["beans", 30],
      ]),
    );

    expect(allocations).toEqual([
      { entryId: "one", ingredientId: "rice", required: 100, reserved: 0 },
      { entryId: "one", ingredientId: "beans", required: 100, reserved: 30 },
    ]);
  });
});
