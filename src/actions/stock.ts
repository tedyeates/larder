"use server";

import { and, eq, gte } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { ingredients, stockEntries } from "@/db/schema";
import { addDays, todayIso } from "@/domain/dates";
import { balance, isEffectivelyEmpty, planDeduction, type StockEntry } from "@/domain/ledger";
import { assertUnitCode, baseUnitFor, formatQuantity, toBase, type UnitCode } from "@/domain/units";
import { auth } from "@/lib/auth/server";
import { getOrCreateAppUser } from "@/lib/users";

const adjustInput = z.object({
  ingredientId: z.uuid(),
  amount: z.coerce.number().positive().max(1_000_000),
  unit: z.string().min(1).max(16),
  mode: z.enum(["add", "use", "discard"]),
  bestBefore: z.string().optional(),
  note: z.string().max(200).optional(),
});

export interface AdjustResult {
  readonly error?: string;
  readonly message?: string;
  /** The purchase lot just written, so the UI can offer a one-tap undo. */
  readonly entryId?: string;
  /** Signed base-unit change actually written, so the UI can stay optimistic. */
  readonly applied?: number;
}

/**
 * Add stock, use it up, or discard it. All three are ledger entries:
 * additions are purchase lots, usage is FEFO against the oldest lots, and
 * nothing is ever mutated in place.
 */
export async function adjustStock(formData: FormData): Promise<AdjustResult> {
  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const parsed = adjustInput.safeParse({
    ingredientId: formData.get("ingredientId"),
    amount: formData.get("amount"),
    unit: formData.get("unit"),
    mode: formData.get("mode"),
    bestBefore: formData.get("bestBefore") || undefined,
    note: formData.get("note") || undefined,
  });
  if (!parsed.success) return { error: "Check the amount and the unit." };

  const appUser = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  const [ingredient] = await db
    .select()
    .from(ingredients)
    .where(and(eq(ingredients.id, parsed.data.ingredientId), eq(ingredients.userId, appUser.id)))
    .limit(1);
  if (!ingredient) return { error: "That ingredient isn't in your catalogue." };

  const units = {
    id: ingredient.id,
    name: ingredient.name,
    stockUnit: ingredient.stockUnit as UnitCode,
    gramsPer: ingredient.gramsPer ?? undefined,
  };

  let amountInBase: number;
  try {
    amountInBase = toBase(parsed.data.amount, assertUnitCode(parsed.data.unit), units);
  } catch {
    return { error: `${parsed.data.unit} can't be converted for ${ingredient.name}.` };
  }
  if (amountInBase <= 0) return { error: "The amount must be greater than zero." };

  const today = todayIso();

  if (parsed.data.mode === "add") {
    const bestBefore =
      parsed.data.bestBefore ??
      (ingredient.shelfLifeDays === null ? null : addDays(today, ingredient.shelfLifeDays));

    const [entry] = await db
      .insert(stockEntries)
      .values({
        userId: appUser.id,
        ingredientId: ingredient.id,
        quantity: amountInBase,
        unitAsEntered: parsed.data.unit,
        quantityAsEntered: parsed.data.amount,
        reason: "purchase",
        acquiredAt: today,
        bestBefore,
        note: parsed.data.note,
      })
      .returning({ id: stockEntries.id });

    revalidatePath("/pantry");
    return {
      message: `Added ${formatQuantity(amountInBase, units)} of ${ingredient.name}.`,
      entryId: entry?.id,
      applied: amountInBase,
    };
  }

  const lots = await db
    .select()
    .from(stockEntries)
    .where(and(eq(stockEntries.userId, appUser.id), eq(stockEntries.ingredientId, ingredient.id)));

  const entries: StockEntry[] = lots.map((lot) => ({
    id: lot.id,
    ingredientId: lot.ingredientId,
    quantity: lot.quantity,
    acquiredAt: lot.acquiredAt,
    bestBefore: lot.bestBefore,
    reason: lot.reason,
  }));

  const deduction = planDeduction(entries, amountInBase);
  if (deduction.deducted <= 0) {
    return {
      error: `There's no ${ingredient.name} in stock to ${parsed.data.mode === "discard" ? "discard" : "use"}.`,
    };
  }

  await db.transaction(async (tx) => {
    for (const consumption of deduction.consumptions) {
      await tx.insert(stockEntries).values({
        userId: appUser.id,
        ingredientId: ingredient.id,
        quantity: -consumption.amount,
        unitAsEntered: parsed.data.unit,
        quantityAsEntered: -parsed.data.amount,
        reason: parsed.data.mode === "discard" ? "discard" : "adjust",
        acquiredAt: today,
        note: parsed.data.note,
      });
    }
  });

  revalidatePath("/pantry");

  if (deduction.shortfall > 0) {
    return {
      message: `Only had ${formatQuantity(deduction.deducted, units)}. The pantry is now empty.`,
      applied: -deduction.deducted,
    };
  }
  return {
    message: `Removed ${formatQuantity(deduction.deducted, units)} of ${ingredient.name}.`,
    applied: -deduction.deducted,
  };
}

/**
 * Empty an ingredient in one action. This is an ordinary FEFO consumption of
 * everything on hand, recorded as an adjustment with a note, so the ledger
 * still explains where the stock went.
 */
export async function clearStock(ingredientId: string): Promise<AdjustResult> {
  const parsed = z.uuid().safeParse(ingredientId);
  if (!parsed.success) return { error: "That ingredient doesn't look right." };

  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const appUser = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
  const db = getDb();

  const [ingredient] = await db
    .select()
    .from(ingredients)
    .where(and(eq(ingredients.id, parsed.data), eq(ingredients.userId, appUser.id)))
    .limit(1);
  if (!ingredient) return { error: "That ingredient isn't in your catalogue." };

  const units = {
    id: ingredient.id,
    name: ingredient.name,
    stockUnit: ingredient.stockUnit as UnitCode,
    gramsPer: ingredient.gramsPer ?? undefined,
  };

  const lots = await db
    .select()
    .from(stockEntries)
    .where(and(eq(stockEntries.userId, appUser.id), eq(stockEntries.ingredientId, ingredient.id)));

  const entries: StockEntry[] = lots.map((lot) => ({
    id: lot.id,
    ingredientId: lot.ingredientId,
    quantity: lot.quantity,
    acquiredAt: lot.acquiredAt,
    bestBefore: lot.bestBefore,
    reason: lot.reason,
  }));

  const onHand = balance(entries);
  if (onHand <= 0) return { message: `${ingredient.name} is already empty.` };

  const deduction = planDeduction(entries, onHand);
  const today = todayIso();
  const base = baseUnitFor(units.stockUnit);

  await db.transaction(async (tx) => {
    if (deduction.consumptions.length === 0) {
      // Guard against a rounding path that leaves a positive balance without a
      // lot to draw from: write the residual off directly.
      await tx.insert(stockEntries).values({
        userId: appUser.id,
        ingredientId: ingredient.id,
        quantity: -onHand,
        unitAsEntered: base,
        quantityAsEntered: -onHand,
        reason: "adjust",
        acquiredAt: today,
        note: "Cleared from pantry",
      });
      return;
    }

    for (const consumption of deduction.consumptions) {
      await tx.insert(stockEntries).values({
        userId: appUser.id,
        ingredientId: ingredient.id,
        quantity: -consumption.amount,
        unitAsEntered: base,
        quantityAsEntered: -consumption.amount,
        reason: "adjust",
        acquiredAt: today,
        note: "Cleared from pantry",
      });
    }
  });

  revalidatePath("/pantry");
  if (isEffectivelyEmpty(deduction.deducted) || deduction.consumptions.length === 0) {
    return { message: `Cleared the last of ${ingredient.name}.` };
  }
  return { message: `Cleared ${formatQuantity(deduction.deducted, units)} of ${ingredient.name}.` };
}

/**
 * Undo a just-added purchase lot. Restricted to purchase rows created in the
 * last five minutes so a stale toast cannot erase real history.
 */
export async function undoStockEntry(entryId: string): Promise<AdjustResult> {
  const parsed = z.uuid().safeParse(entryId);
  if (!parsed.success) return { error: "That stock entry doesn't look right." };

  const { data: session } = await auth.getSession();
  if (!session?.user) return { error: "You are signed out." };

  const appUser = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });

  const cutoff = new Date(Date.now() - 5 * 60_000);
  const deleted = await getDb()
    .delete(stockEntries)
    .where(
      and(
        eq(stockEntries.id, parsed.data),
        eq(stockEntries.userId, appUser.id),
        eq(stockEntries.reason, "purchase"),
        gte(stockEntries.createdAt, cutoff),
      ),
    )
    .returning({ id: stockEntries.id });

  if (deleted.length === 0) return { error: "That addition is already gone." };

  revalidatePath("/pantry");
  return { message: "Addition undone." };
}
