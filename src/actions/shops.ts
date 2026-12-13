"use server";

import { and, asc, desc, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import { aisles, ingredients, shops } from "@/db/schema";
import { auth } from "@/lib/auth/server";
import { slugify } from "@/lib/slug";
import { getOrCreateAppUser } from "@/lib/users";

export interface ShopActionResult {
  readonly error?: string;
  readonly message?: string;
}

const nameInput = z.string().trim().min(1).max(60);
const idInput = z.uuid();
const directionInput = z.enum(["up", "down"]);

async function context() {
  const { data: session } = await auth.getSession();
  if (!session?.user) return null;
  return getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });
}

function touch() {
  revalidatePath("/settings/shops");
  revalidatePath("/shop");
  revalidatePath("/pantry");
}

async function ownedShop(userId: string, shopId: string) {
  const [row] = await getDb()
    .select({ id: shops.id, name: shops.name, slug: shops.slug })
    .from(shops)
    .where(and(eq(shops.id, shopId), eq(shops.userId, userId)))
    .limit(1);
  return row ?? null;
}

export async function createShop(raw: unknown): Promise<ShopActionResult> {
  const parsed = nameInput.safeParse(raw);
  if (!parsed.success) return { error: "Give the shop a name." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const slug = slugify(parsed.data);
  if (slug === "") return { error: "That shop name needs letters or numbers." };

  const [existing] = await db
    .select({ id: shops.id })
    .from(shops)
    .where(and(eq(shops.userId, user.id), eq(shops.slug, slug)))
    .limit(1);
  if (existing) return { error: `${parsed.data} already exists.` };

  const [highest] = await db
    .select({ max: shops.sortOrder })
    .from(shops)
    .where(eq(shops.userId, user.id))
    .orderBy(desc(shops.sortOrder))
    .limit(1);

  await db.insert(shops).values({
    userId: user.id,
    name: parsed.data,
    slug,
    sortOrder: (highest?.max ?? -1) + 1,
  });

  touch();
  return { message: `${parsed.data} added.` };
}

export async function renameShop(raw: unknown): Promise<ShopActionResult> {
  const parsed = z.object({ shopId: idInput, name: nameInput }).safeParse(raw);
  if (!parsed.success) return { error: "Give the shop a name." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const shop = await ownedShop(user.id, parsed.data.shopId);
  if (!shop) return { error: "That shop is gone." };

  const slug = slugify(parsed.data.name);
  if (slug === "") return { error: "That shop name needs letters or numbers." };

  const [clash] = await db
    .select({ id: shops.id })
    .from(shops)
    .where(and(eq(shops.userId, user.id), eq(shops.slug, slug)))
    .limit(1);
  if (clash && clash.id !== shop.id) return { error: `${parsed.data.name} already exists.` };

  await db.update(shops).set({ name: parsed.data.name, slug }).where(eq(shops.id, shop.id));

  touch();
  return { message: "Shop renamed." };
}

export async function deleteShop(shopId: unknown): Promise<ShopActionResult> {
  const parsed = idInput.safeParse(shopId);
  if (!parsed.success) return { error: "That shop doesn't look right." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const deleted = await getDb()
    .delete(shops)
    .where(and(eq(shops.id, parsed.data), eq(shops.userId, user.id)))
    .returning({ name: shops.name });
  if (deleted.length === 0) return { error: "That shop is gone." };

  touch();
  return { message: `${deleted[0]?.name ?? "Shop"} removed. Ingredients became unassigned.` };
}

export async function moveShop(raw: unknown): Promise<ShopActionResult> {
  const parsed = z.object({ shopId: idInput, direction: directionInput }).safeParse(raw);
  if (!parsed.success) return { error: "That move doesn't look right." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const rows = await db
    .select({ id: shops.id })
    .from(shops)
    .where(eq(shops.userId, user.id))
    .orderBy(asc(shops.sortOrder), asc(shops.name));
  const index = rows.findIndex((row) => row.id === parsed.data.shopId);
  if (index === -1) return { error: "That shop is gone." };

  const swap = parsed.data.direction === "up" ? index - 1 : index + 1;
  if (swap < 0 || swap >= rows.length) return { message: "Already at the end." };

  const reordered = [...rows];
  const moved = reordered[index];
  const other = reordered[swap];
  if (!moved || !other) return { error: "That shop is gone." };
  reordered[index] = other;
  reordered[swap] = moved;

  await db.transaction(async (tx) => {
    for (const [order, row] of reordered.entries()) {
      await tx.update(shops).set({ sortOrder: order }).where(eq(shops.id, row.id));
    }
  });

  touch();
  return { message: "Shop order saved." };
}

export async function createAisle(raw: unknown): Promise<ShopActionResult> {
  const parsed = z.object({ shopId: idInput, name: nameInput }).safeParse(raw);
  if (!parsed.success) return { error: "Give the aisle a name." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const shop = await ownedShop(user.id, parsed.data.shopId);
  if (!shop) return { error: "That shop is gone." };

  const slug = slugify(parsed.data.name);
  if (slug === "") return { error: "That aisle name needs letters or numbers." };

  const [existing] = await db
    .select({ id: aisles.id })
    .from(aisles)
    .where(and(eq(aisles.shopId, shop.id), eq(aisles.slug, slug)))
    .limit(1);
  if (existing) return { error: `${parsed.data.name} already exists in ${shop.name}.` };

  const [highest] = await db
    .select({ max: aisles.sortOrder })
    .from(aisles)
    .where(eq(aisles.shopId, shop.id))
    .orderBy(desc(aisles.sortOrder))
    .limit(1);

  await db.insert(aisles).values({
    shopId: shop.id,
    name: parsed.data.name,
    slug,
    sortOrder: (highest?.max ?? -1) + 1,
  });

  touch();
  return { message: `${parsed.data.name} added to ${shop.name}.` };
}

export async function renameAisle(raw: unknown): Promise<ShopActionResult> {
  const parsed = z.object({ aisleId: idInput, name: nameInput }).safeParse(raw);
  if (!parsed.success) return { error: "Give the aisle a name." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [aisle] = await db
    .select({ id: aisles.id, shopId: aisles.shopId })
    .from(aisles)
    .innerJoin(shops, eq(aisles.shopId, shops.id))
    .where(and(eq(aisles.id, parsed.data.aisleId), eq(shops.userId, user.id)))
    .limit(1);
  if (!aisle) return { error: "That aisle is gone." };

  const slug = slugify(parsed.data.name);
  if (slug === "") return { error: "That aisle name needs letters or numbers." };

  const [clash] = await db
    .select({ id: aisles.id })
    .from(aisles)
    .where(and(eq(aisles.shopId, aisle.shopId), eq(aisles.slug, slug)))
    .limit(1);
  if (clash && clash.id !== aisle.id) return { error: `${parsed.data.name} already exists here.` };

  await db.update(aisles).set({ name: parsed.data.name, slug }).where(eq(aisles.id, aisle.id));

  touch();
  return { message: "Aisle renamed." };
}

export async function deleteAisle(aisleId: unknown): Promise<ShopActionResult> {
  const parsed = idInput.safeParse(aisleId);
  if (!parsed.success) return { error: "That aisle doesn't look right." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [aisle] = await db
    .select({ id: aisles.id, name: aisles.name })
    .from(aisles)
    .innerJoin(shops, eq(aisles.shopId, shops.id))
    .where(and(eq(aisles.id, parsed.data), eq(shops.userId, user.id)))
    .limit(1);
  if (!aisle) return { error: "That aisle is gone." };

  await db.delete(aisles).where(eq(aisles.id, aisle.id));

  touch();
  return { message: `${aisle.name} removed. Ingredients there became unassigned.` };
}

export async function moveAisle(raw: unknown): Promise<ShopActionResult> {
  const parsed = z.object({ aisleId: idInput, direction: directionInput }).safeParse(raw);
  if (!parsed.success) return { error: "That move doesn't look right." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [current] = await db
    .select({ id: aisles.id, shopId: aisles.shopId })
    .from(aisles)
    .innerJoin(shops, eq(aisles.shopId, shops.id))
    .where(and(eq(aisles.id, parsed.data.aisleId), eq(shops.userId, user.id)))
    .limit(1);
  if (!current) return { error: "That aisle is gone." };

  const rows = await db
    .select({ id: aisles.id })
    .from(aisles)
    .where(eq(aisles.shopId, current.shopId))
    .orderBy(asc(aisles.sortOrder), asc(aisles.name));
  const index = rows.findIndex((row) => row.id === current.id);
  if (index === -1) return { error: "That aisle is gone." };

  const swap = parsed.data.direction === "up" ? index - 1 : index + 1;
  if (swap < 0 || swap >= rows.length) return { message: "Already at the end." };

  const reordered = [...rows];
  const moved = reordered[index];
  const other = reordered[swap];
  if (!moved || !other) return { error: "That aisle is gone." };
  reordered[index] = other;
  reordered[swap] = moved;

  await db.transaction(async (tx) => {
    for (const [order, row] of reordered.entries()) {
      await tx.update(aisles).set({ sortOrder: order }).where(eq(aisles.id, row.id));
    }
  });

  touch();
  return { message: "Aisle order saved." };
}

export async function setIngredientLocation(raw: unknown): Promise<ShopActionResult> {
  const parsed = z
    .object({
      ingredientId: idInput,
      shopId: idInput.nullable(),
      aisleId: idInput.nullable(),
    })
    .safeParse(raw);
  if (!parsed.success) return { error: "That routing doesn't look right." };

  const user = await context();
  if (!user) return { error: "You are signed out." };

  const db = getDb();
  const [ingredient] = await db
    .select({ id: ingredients.id, name: ingredients.name })
    .from(ingredients)
    .where(and(eq(ingredients.id, parsed.data.ingredientId), eq(ingredients.userId, user.id)))
    .limit(1);
  if (!ingredient) return { error: "That ingredient is gone." };

  const shopId = parsed.data.shopId;
  let aisleId = parsed.data.aisleId;
  if (shopId === null) {
    aisleId = null;
  } else {
    const shop = await ownedShop(user.id, shopId);
    if (!shop) return { error: "That shop is gone." };
    if (aisleId !== null) {
      const [aisle] = await db
        .select({ id: aisles.id, shopId: aisles.shopId })
        .from(aisles)
        .where(eq(aisles.id, aisleId))
        .limit(1);
      if (!aisle || aisle.shopId !== shopId) {
        return { error: "That aisle belongs to a different shop." };
      }
    }
  }

  await db.update(ingredients).set({ shopId, aisleId }).where(eq(ingredients.id, ingredient.id));

  touch();
  return { message: `${ingredient.name} routing saved.` };
}
