import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { aisles, categories, ingredients, shops } from "@/db/schema";

export interface AisleOption {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly sortOrder: number;
}

export interface ShopWithAisles {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly sortOrder: number;
  readonly aisles: readonly AisleOption[];
}

export interface IngredientLocation {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly shopId: string | null;
  readonly aisleId: string | null;
}

/** Shops and their aisles, in walk order. */
export async function listShops(userId: string): Promise<ShopWithAisles[]> {
  const db = getDb();
  const [shopRows, aisleRows] = await Promise.all([
    db
      .select({
        id: shops.id,
        name: shops.name,
        slug: shops.slug,
        sortOrder: shops.sortOrder,
      })
      .from(shops)
      .where(eq(shops.userId, userId))
      .orderBy(asc(shops.sortOrder), asc(shops.name)),
    db
      .select({
        id: aisles.id,
        shopId: aisles.shopId,
        name: aisles.name,
        slug: aisles.slug,
        sortOrder: aisles.sortOrder,
      })
      .from(aisles)
      .innerJoin(shops, eq(aisles.shopId, shops.id))
      .where(eq(shops.userId, userId))
      .orderBy(asc(aisles.sortOrder), asc(aisles.name)),
  ]);

  const byShop = new Map<string, AisleOption[]>();
  for (const aisle of aisleRows) {
    const list = byShop.get(aisle.shopId) ?? [];
    list.push({
      id: aisle.id,
      name: aisle.name,
      slug: aisle.slug,
      sortOrder: aisle.sortOrder,
    });
    byShop.set(aisle.shopId, list);
  }

  return shopRows.map((shop) => ({
    ...shop,
    aisles: byShop.get(shop.id) ?? [],
  }));
}

/** Every ingredient with its current shop and aisle, for the routing editor. */
export async function listIngredientLocations(userId: string): Promise<IngredientLocation[]> {
  const rows = await getDb()
    .select({
      id: ingredients.id,
      name: ingredients.name,
      category: categories.name,
      shopId: ingredients.shopId,
      aisleId: ingredients.aisleId,
    })
    .from(ingredients)
    .innerJoin(categories, eq(ingredients.categoryId, categories.id))
    .where(eq(ingredients.userId, userId))
    .orderBy(asc(ingredients.name));

  return rows;
}
