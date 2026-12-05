/**
 * Quick stock steppers are measured in the ingredient's base unit: grams,
 * millilitres, or the count unit. Ten of a weight or volume is a useful nudge;
 * a count unit moves one at a time.
 */

import { baseUnitFor, type UnitCode, unitFamily } from "./units";

const MEASURE_STEPS = [5, 10, 25, 50, 100, 250, 500, 1_000] as const;
const COUNT_STEPS = [1, 2, 3, 5, 10] as const;

export function defaultPantryStep(stockUnit: UnitCode): number {
  return unitFamily(baseUnitFor(stockUnit)) === "count" ? 1 : 10;
}

export function pantryStepOptions(stockUnit: UnitCode): readonly number[] {
  return unitFamily(baseUnitFor(stockUnit)) === "count" ? COUNT_STEPS : MEASURE_STEPS;
}
