"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { equipment } from "@/db/schema";
import { auth } from "@/lib/auth/server";
import { getOrCreateAppUser } from "@/lib/users";

const addInput = z.object({
  name: z.string().trim().min(1).max(80),
  quantity: z.coerce.number().int().min(1).max(99).default(1),
  notes: z.string().trim().max(200).optional(),
});

export interface EquipmentResult {
  readonly error?: string;
  readonly message?: string;
}

async function context() {
  const { data: session } = await auth.getSession();
  if (!session?.user) return null;
  return getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
}

/** Add kit to the pantry's equipment list; adding the same name stacks it. */
export async function addEquipment(input: unknown): Promise<EquipmentResult> {
  const parsed = addInput.safeParse(input);
  if (!parsed.success) return { error: "Give the equipment a name." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [existing] = await db
    .select({ id: equipment.id, quantity: equipment.quantity })
    .from(equipment)
    .where(and(eq(equipment.userId, user.id), eq(equipment.name, parsed.data.name)))
    .limit(1);

  if (existing) {
    await db
      .update(equipment)
      .set({ quantity: Math.min(99, existing.quantity + parsed.data.quantity) })
      .where(eq(equipment.id, existing.id));
  } else {
    await db.insert(equipment).values({
      userId: user.id,
      name: parsed.data.name,
      quantity: parsed.data.quantity,
      notes: parsed.data.notes ?? null,
    });
  }

  revalidatePath("/pantry");
  return { message: `${parsed.data.name} added.` };
}

export async function removeEquipment(id: string): Promise<EquipmentResult> {
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return { error: "That equipment doesn't look right." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const deleted = await db
    .delete(equipment)
    .where(and(eq(equipment.id, parsed.data), eq(equipment.userId, user.id)))
    .returning({ id: equipment.id });
  if (deleted.length === 0) return { error: "That equipment is already gone." };

  revalidatePath("/pantry");
  return { message: "Removed." };
}
