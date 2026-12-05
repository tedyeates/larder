/** Meal slots in the order a day eats them. Shared by server and client code. */
export type Slot = "breakfast" | "lunch" | "dinner";

export const SLOTS: readonly Slot[] = ["breakfast", "lunch", "dinner"];
