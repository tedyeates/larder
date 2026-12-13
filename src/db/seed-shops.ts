import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { slugify } from "../lib/slug";
import { verifiedConnectionString } from "./connection";
import { aisles, categories, ingredients, shops, users } from "./schema";
import { CATEGORY_ROUTES, DEFAULT_SHOPS, NAME_ROUTES, type SeedRoute } from "./seed/shops";

/**
 * Seed the starter shops, aisles and ingredient routing. Safe to re-run:
 * shops and aisles are matched on slug, and an ingredient's routing is only
 * filled in when it has no shop yet. Run after `db:seed`.
 */

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");

  const pool = new Pool({ connectionString: verifiedConnectionString(url), max: 2 });
  const db = drizzle(pool);

  try {
    const user = (await db.select().from(users).limit(1))[0];
    if (!user) throw new Error("No user yet. Run db:seed first.");

    for (const template of DEFAULT_SHOPS) {
      await db
        .insert(shops)
        .values({
          userId: user.id,
          name: template.name,
          slug: template.slug,
          sortOrder: DEFAULT_SHOPS.indexOf(template),
        })
        .onConflictDoNothing({ target: [shops.userId, shops.slug] });
    }

    const shopRows = await db.select().from(shops).where(eq(shops.userId, user.id));
    const shopBySlug = new Map(shopRows.map((shop) => [shop.slug, shop]));

    for (const template of DEFAULT_SHOPS) {
      const shop = shopBySlug.get(template.slug);
      if (!shop) throw new Error(`Could not create ${template.name}`);
      for (const [order, aisleName] of template.aisles.entries()) {
        await db
          .insert(aisles)
          .values({
            shopId: shop.id,
            name: aisleName,
            slug: slugify(aisleName),
            sortOrder: order,
          })
          .onConflictDoNothing({ target: [aisles.shopId, aisles.slug] });
      }
    }

    const aisleRows = await db
      .select({ id: aisles.id, shopId: aisles.shopId, slug: aisles.slug })
      .from(aisles);
    const aisleKey = (shopId: string, slug: string) => `${shopId}:${slug}`;
    const aisleByKey = new Map(
      aisleRows.map((aisle) => [aisleKey(aisle.shopId, aisle.slug), aisle]),
    );

    const categoryRows = await db
      .select({ id: categories.id, slug: categories.slug })
      .from(categories)
      .where(eq(categories.userId, user.id));
    const categorySlug = new Map(categoryRows.map((category) => [category.id, category.slug]));

    const ingredientRows = await db
      .select({
        id: ingredients.id,
        name: ingredients.name,
        aliases: ingredients.aliases,
        categoryId: ingredients.categoryId,
        shopId: ingredients.shopId,
      })
      .from(ingredients)
      .where(eq(ingredients.userId, user.id));

    const routeFor = (name: string, aliases: readonly string[], category: string): SeedRoute => {
      for (const candidate of [name, ...aliases]) {
        const match = NAME_ROUTES[candidate.trim().toLowerCase()];
        if (match) return match;
      }
      return CATEGORY_ROUTES[category] ?? { shop: "lidl", aisle: null };
    };

    let assigned = 0;
    for (const ingredient of ingredientRows) {
      if (ingredient.shopId !== null) continue;

      const route = routeFor(
        ingredient.name,
        ingredient.aliases ?? [],
        categorySlug.get(ingredient.categoryId) ?? "other",
      );
      const shop = shopBySlug.get(route.shop);
      if (!shop) continue;
      const aisle =
        route.aisle === null
          ? null
          : (aisleByKey.get(aisleKey(shop.id, slugify(route.aisle))) ?? null);

      await db
        .update(ingredients)
        .set({ shopId: shop.id, aisleId: aisle?.id ?? null })
        .where(eq(ingredients.id, ingredient.id));
      assigned += 1;
    }

    console.log(
      `Shop routing ready: ${shopRows.length} shops, ${aisleRows.length} aisles, ${assigned} ingredients assigned.`,
    );
  } finally {
    await pool.end();
  }
}

await main();
