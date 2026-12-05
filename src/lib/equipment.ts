import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { equipment } from "@/db/schema";

export interface EquipmentItem {
  readonly id: string;
  readonly name: string;
  readonly quantity: number;
  readonly notes: string | null;
}

/** Non-food kit, alphabetical. Not part of the stock ledger. */
export async function listEquipment(userId: string): Promise<EquipmentItem[]> {
  return getDb()
    .select({
      id: equipment.id,
      name: equipment.name,
      quantity: equipment.quantity,
      notes: equipment.notes,
    })
    .from(equipment)
    .where(eq(equipment.userId, userId))
    .orderBy(equipment.name);
}
