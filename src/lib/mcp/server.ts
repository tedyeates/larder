import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db";
import {
  categories,
  ingredients,
  leftovers,
  mealPlanEntries,
  mealPlans,
  recipeIngredients,
  recipes,
  shoppingItems,
  stockEntries,
} from "@/db/schema";
import { daysBetween } from "@/domain/dates";
import { balance } from "@/domain/ledger";
import { buyPackFor, packNote } from "@/domain/packs";
import { diffAgainstPantry, planRequirements } from "@/domain/plan";
import {
  assertUnitCode,
  baseUnitFor,
  entryUnits,
  isUnitCode,
  parseUnit,
  toBase,
  type UnitCode,
} from "@/domain/units";
import { ensureCategory } from "@/lib/categories";
import { listEquipment } from "@/lib/equipment";
import { getPantryRows } from "@/lib/pantry";
import { currentWeek, ensurePlan, listLeftovers, loadWeek } from "@/lib/plan";
import { rebalanceReservations, reservedByIngredient } from "@/lib/reservations";
import { getOpenList } from "@/lib/shop";
import { listShops } from "@/lib/shops";
import { slugify } from "@/lib/slug";

const INSTRUCTIONS = `Larder is a deterministic pantry and meal-planning ledger.

Rules that matter:
- Balances are sums over an append-only ledger. Never invent or adjust a number.
- Quantities live in each ingredient's stock unit. Recipe units may be written as
  cups, tablespoons, teaspoons, grams, etc.; common spellings are normalised. If
  a unit still can't be converted, say so and ask; never guess a weight or volume.
- create_ingredient is idempotent and merges grams_per into an existing item, so
  use it to fill missing cup/spoon/piece weights before saving a recipe.
- Recipes may carry ai_notes: planning constraints such as "serve with a salad".
  Read them with get_recipe or search_recipes before planning. A day/slot may
  hold more than one dish, so a main and a side can share a meal.
- Cooking deducts oldest-first. Plans are proposals until the human cooks.
- Leftovers are already-cooked portions: assigning one to a meal deducts nothing.
- Prefer stock that is close to its best-before date.
- You may propose a week with create_meal_plan. It is saved as a draft: the human
  must activate it before it affects shopping or cooking. create_meal_plan
  replaces only the day/slot targets you name; to fix an existing draft, read it
  with get_week_plan and remove extra rows with delete_meal_plan_entries. Only
  agent-created planned rows in a draft can be deleted; active and cooked weeks
  are read-only.
- When the library has nothing suitable, source a recipe from the web, present it
  with its source link, and only save it after the human agrees. Resolve ingredient
  names with list_ingredients first; create_ingredient for anything genuinely new.
- Equipment is separate from food stock. Call list_equipment before assuming a
  tin, tray or tool size is available.
- You may add extras to the shopping list with add_shopping_items. Use it for
  things outside a recipe's ingredient list, not for normal plan shortfalls.
- Shop routing and aisle order live in Larder. propose_shopping_list returns the
  shop and aisle for every missing item; group the preview by those instead of
  maintaining separate Shop Config files.

You cannot cook, tick shopping items, or adjust stock. The human confirms reality.`;

const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

const recipeLineInput = z.object({
  ingredient_id: z.uuid().optional(),
  name: z.string().min(1).max(120).optional(),
  quantity: z.number().positive().max(1_000_000),
  unit: z.string().min(1).max(16),
  note: z.string().max(200).optional(),
  optional: z.boolean().optional(),
});

type CatalogueIngredient = typeof ingredients.$inferSelect;

interface ResolvedRecipeLine {
  readonly item: CatalogueIngredient;
  readonly quantity: number;
  readonly unit: UnitCode;
  readonly note?: string;
  readonly optional?: boolean;
}

type RecipeLineInput = z.infer<typeof recipeLineInput>;

/**
 * Match recipe lines to the catalogue and prove every unit converts. Returns
 * either the resolved lines or a ready-to-send error payload, so create and
 * update share exactly the same validation.
 */
async function resolveRecipeLines(
  userId: string,
  lines: readonly RecipeLineInput[],
): Promise<{ resolved: ResolvedRecipeLine[] } | { error: unknown }> {
  const catalogue = await getDb().select().from(ingredients).where(eq(ingredients.userId, userId));

  const byId = new Map(catalogue.map((item) => [item.id, item]));
  const byName = new Map<string, CatalogueIngredient>();
  for (const item of catalogue) {
    byName.set(item.name.toLowerCase(), item);
    for (const alias of item.aliases ?? []) byName.set(alias.toLowerCase(), item);
  }

  const unresolved: string[] = [];
  const conversionErrors: string[] = [];
  const resolved: ResolvedRecipeLine[] = [];

  for (const line of lines) {
    const item = line.ingredient_id
      ? byId.get(line.ingredient_id)
      : line.name
        ? (byName.get(line.name.toLowerCase()) ??
          catalogue.find((candidate) => candidate.slug === slugify(line.name ?? "")))
        : undefined;

    if (!item) {
      unresolved.push(line.name ?? line.ingredient_id ?? "unknown");
      continue;
    }

    const unit = parseUnit(line.unit);
    if (unit === null) {
      conversionErrors.push(
        `${item.name}: "${line.unit}" is not a unit Larder knows. Use a unit such as g, kg, ml, l, tsp, tbsp, cup, oz, lb, fl oz, each, clove, slice, head, bunch, can or pack.`,
      );
      continue;
    }

    try {
      toBase(line.quantity, unit, {
        id: item.id,
        name: item.name,
        stockUnit: item.stockUnit as UnitCode,
        gramsPer: item.gramsPer ?? undefined,
      });
    } catch {
      conversionErrors.push(
        `${item.name}: ${unit} does not convert to ${item.stockUnit}. Set grams per ${unit} with create_ingredient or ask the human.`,
      );
      continue;
    }

    resolved.push({
      item,
      quantity: line.quantity,
      unit,
      note: line.note,
      optional: line.optional,
    });
  }

  if (unresolved.length > 0 || conversionErrors.length > 0) {
    return {
      error: {
        error: "Nothing was saved. Fix these lines and call again.",
        unresolved,
        conversion_errors: conversionErrors,
        hint: "Use list_ingredients to find ids, create_ingredient for new items, or ask the human how they measure it.",
      },
    };
  }

  return { resolved };
}

function stepsToText(steps: string | string[] | undefined): { text: string }[] | undefined {
  if (steps === undefined) return undefined;
  const list = typeof steps === "string" ? steps.split("\n") : steps;
  return list
    .map((step) => step.trim())
    .filter((step) => step.length > 0)
    .map((text) => ({ text }));
}

export function buildLarderServer(userId: string): McpServer {
  const server = new McpServer(
    { name: "larder", version: "0.1.0" },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool(
    "list_pantry",
    {
      title: "List pantry",
      description:
        "Every ingredient in stock with its balance, unit, status (Out/Low/Use soon/OK) and best-before date.",
      inputSchema: {
        query: z.string().optional().describe("Filter by ingredient name"),
        include_empty: z.boolean().optional().describe("Include ingredients at zero"),
      },
    },
    async ({ query, include_empty }) => {
      const rows = await getPantryRows(userId);
      const needle = query?.trim().toLowerCase();
      const filtered = rows.filter(
        (row) =>
          (include_empty === true || row.onHand > 0) &&
          (needle === undefined || needle === "" || row.name.toLowerCase().includes(needle)),
      );
      return text(
        filtered.map((row) => ({
          ingredient: row.name,
          amount: row.display,
          status: row.status,
          use_by: row.earliestBestBefore,
        })),
      );
    },
  );

  server.registerTool(
    "expiring_soon",
    {
      title: "Expiring soon",
      description: "Stock that is closest to its best-before date, oldest first.",
      inputSchema: {
        within_days: z.number().int().min(0).max(60).optional(),
      },
    },
    async ({ within_days }) => {
      const days = within_days ?? 3;
      const rows = await getPantryRows(userId);
      return text(
        rows
          .filter(
            (row) => row.onHand > 0 && row.daysUntilExpiry !== null && row.daysUntilExpiry <= days,
          )
          .sort((a, b) => (a.daysUntilExpiry ?? 0) - (b.daysUntilExpiry ?? 0))
          .map((row) => ({
            ingredient: row.name,
            amount: row.display,
            days_until: row.daysUntilExpiry,
            use_by: row.earliestBestBefore,
          })),
      );
    },
  );

  server.registerTool(
    "list_leftovers",
    {
      title: "List leftovers",
      description:
        "Cooked portions in the fridge, their use-by date, and how many are still free to plan (portions = whole batch, available = not already planned).",
      inputSchema: {},
    },
    async () => text(await listLeftovers(userId)),
  );

  server.registerTool(
    "get_week_plan",
    {
      title: "Get week plan",
      description:
        "The meals planned for a week (Monday-anchored), including each entry_id, status and creator. Defaults to this week.",
      inputSchema: {
        week_start: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Monday of the week, YYYY-MM-DD"),
      },
    },
    async ({ week_start }) => {
      const week = week_start ?? currentWeek();
      const view = await loadWeek(userId, week);
      return text({
        week,
        plan_id: view.planId,
        status: view.status,
        entries: view.entries.map((entry) => ({
          entry_id: entry.id,
          day: entry.day,
          slot: entry.slot,
          kind: entry.kind,
          title: entry.title,
          portions: entry.portions,
          status: entry.status,
          created_by: entry.createdBy,
          substitutions: entry.substitutions.map((substitution) => ({
            ingredient_id: substitution.ingredientId,
            substitute_id: substitution.substituteId,
            substitute: substitution.substituteName,
          })),
          ai_notes: entry.aiNotes ?? null,
        })),
      });
    },
  );

  server.registerTool(
    "search_recipes",
    {
      title: "Search recipes",
      description:
        "Find recipes by title. Returns id, title, servings and ai_notes (planning constraints).",
      inputSchema: {
        query: z.string().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    },
    async ({ query, limit }) => {
      const needle = query?.trim().toLowerCase();
      const rows = await getDb()
        .select({
          id: recipes.id,
          title: recipes.title,
          servings: recipes.servings,
          aiNotes: recipes.aiNotes,
        })
        .from(recipes)
        .where(eq(recipes.userId, userId));
      const filtered = rows
        .filter(
          (row) =>
            needle === undefined || needle === "" || row.title.toLowerCase().includes(needle),
        )
        .slice(0, limit ?? 20);
      return text(
        filtered.map((row) => ({
          id: row.id,
          title: row.title,
          servings: row.servings,
          ai_notes: row.aiNotes ?? null,
        })),
      );
    },
  );

  server.registerTool(
    "get_recipe",
    {
      title: "Get recipe",
      description: "Full recipe including ingredient lines in catalogue names and units.",
      inputSchema: { recipe_id: z.uuid() },
    },
    async ({ recipe_id }) => {
      const db = getDb();
      const [recipe] = await db
        .select()
        .from(recipes)
        .where(and(eq(recipes.id, recipe_id), eq(recipes.userId, userId)))
        .limit(1);
      if (!recipe) return text({ error: "Recipe not found" });

      const lines = await db
        .select({
          raw: recipeIngredients.rawText,
          quantity: recipeIngredients.quantity,
          unit: recipeIngredients.unit,
          ingredient: ingredients.name,
          stockUnit: ingredients.stockUnit,
        })
        .from(recipeIngredients)
        .leftJoin(ingredients, eq(recipeIngredients.ingredientId, ingredients.id))
        .where(eq(recipeIngredients.recipeId, recipe.id))
        .orderBy(recipeIngredients.sortOrder);

      return text({
        id: recipe.id,
        title: recipe.title,
        servings: recipe.servings,
        ai_notes: recipe.aiNotes ?? null,
        steps: recipe.steps,
        ingredients: lines,
      });
    },
  );

  server.registerTool(
    "update_recipe_notes",
    {
      title: "Update recipe AI notes",
      description:
        "Replace the planning notes on an existing recipe. Notes are instructions for an agent, e.g. 'Serve with a salad, so plan two dishes for this meal'. Pass null to clear them.",
      inputSchema: {
        recipe_id: z.uuid(),
        ai_notes: z.string().max(4000).nullable(),
      },
    },
    async ({ recipe_id, ai_notes }) => {
      const db = getDb();
      const [updated] = await db
        .update(recipes)
        .set({ aiNotes: ai_notes?.trim() || null })
        .where(and(eq(recipes.id, recipe_id), eq(recipes.userId, userId)))
        .returning({ id: recipes.id, title: recipes.title, aiNotes: recipes.aiNotes });
      if (!updated) return text({ error: "Recipe not found" });

      revalidatePath("/recipes");
      revalidatePath(`/recipes/${updated.id}`);
      return text({
        recipe_id: updated.id,
        title: updated.title,
        ai_notes: updated.aiNotes ?? null,
      });
    },
  );

  server.registerTool(
    "propose_shopping_list",
    {
      title: "Propose shopping list",
      description:
        "What a week's planned meals need beyond the pantry. Read-only: writes nothing to the list.",
      inputSchema: {
        week_start: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
      },
    },
    async ({ week_start }) => {
      const week = week_start ?? currentWeek();
      const db = getDb();
      const view = await loadWeek(userId, week);
      const meals = view.entries
        .filter((entry) => entry.kind === "recipe" && entry.status === "planned" && entry.recipeId)
        .map((entry) => ({
          recipeId: entry.recipeId as string,
          portions: entry.portions,
          substitutions: new Map(
            entry.substitutions.map((substitution) => [
              substitution.ingredientId,
              substitution.substituteId,
            ]),
          ),
        }));

      if (meals.length === 0) return text({ week, items: [] });

      const recipeIds = [...new Set(meals.map((meal) => meal.recipeId))];
      const [recipeRows, lineRows, catalogue, lots, shopRows] = await Promise.all([
        db.select().from(recipes).where(eq(recipes.userId, userId)),
        db.select().from(recipeIngredients),
        db.select().from(ingredients).where(eq(ingredients.userId, userId)),
        db.select().from(stockEntries).where(eq(stockEntries.userId, userId)),
        listShops(userId),
      ]);
      const shopNames = new Map(shopRows.map((shop) => [shop.id, shop.name]));
      const aisleNames = new Map(
        shopRows.flatMap((shop) => shop.aisles.map((aisle) => [aisle.id, aisle.name] as const)),
      );

      const ingredientMap = new Map(
        catalogue.map((item) => [
          item.id,
          {
            id: item.id,
            name: item.name,
            stockUnit: item.stockUnit as UnitCode,
            gramsPer: item.gramsPer ?? undefined,
            shopId: item.shopId,
            aisleId: item.aisleId,
          },
        ]),
      );

      const recipeMap = new Map(
        recipeRows
          .filter((recipe) => recipeIds.includes(recipe.id))
          .map((recipe) => [
            recipe.id,
            {
              servings: recipe.servings,
              lines: lineRows
                .filter((line) => line.recipeId === recipe.id)
                .map((line) => ({
                  ingredientId: line.ingredientId,
                  quantity: line.quantity,
                  unit: line.unit !== null && isUnitCode(line.unit) ? line.unit : null,
                  optional: line.isOptional,
                  label: line.rawText,
                })),
            },
          ]),
      );

      const { requirements, unresolved } = planRequirements(meals, recipeMap, ingredientMap);

      const balances = new Map<string, number>();
      for (const id of ingredientMap.keys()) {
        balances.set(
          id,
          balance(
            lots
              .filter((lot) => lot.ingredientId === id)
              .map((lot) => ({
                id: lot.id,
                ingredientId: lot.ingredientId,
                quantity: lot.quantity,
                acquiredAt: lot.acquiredAt,
                bestBefore: lot.bestBefore,
                reason: lot.reason,
              })),
          ),
        );
      }

      const reservedElsewhere = await reservedByIngredient(
        userId,
        view.entries.map((entry) => entry.id),
      );
      for (const [ingredientId, reserved] of reservedElsewhere) {
        balances.set(ingredientId, Math.max(0, (balances.get(ingredientId) ?? 0) - reserved));
      }

      const shortfalls = diffAgainstPantry(requirements, balances).map((shortfall) => {
        const item = ingredientMap.get(shortfall.ingredientId);
        return {
          ingredient: item?.name ?? shortfall.ingredientId,
          required: shortfall.required,
          available: shortfall.available,
          missing: shortfall.shortfall,
          unit: item?.stockUnit ?? null,
          shop: item?.shopId === null ? null : (shopNames.get(item?.shopId ?? "") ?? null),
          aisle: item?.aisleId === null ? null : (aisleNames.get(item?.aisleId ?? "") ?? null),
        };
      });

      return text({
        week,
        items: shortfalls,
        unresolved: unresolved.map((line) => ({ recipe_id: line.recipeId, detail: line.detail })),
      });
    },
  );

  const shoppingExtraInput = z.object({
    label: z.string().trim().min(1).max(80).optional(),
    ingredient: z.string().trim().min(1).max(120).optional(),
    ingredient_id: z.uuid().optional(),
    quantity: z.number().positive().max(1_000_000).optional(),
    unit: z.string().trim().min(1).max(16).optional(),
    note: z.string().trim().max(200).optional(),
  });

  server.registerTool(
    "add_shopping_items",
    {
      title: "Add shopping items",
      description:
        "Add extra items to the open shopping list: ingredients by id or name, or free-text extras such as birthday candles. For a catalogue ingredient, omitting quantity uses the pantry's default buy size. Use for things outside the planned recipe shortfalls; the human still ticks and buys them.",
      inputSchema: {
        items: z.array(shoppingExtraInput).min(1).max(30),
      },
    },
    async ({ items }) => {
      const db = getDb();
      const catalogue = await db.select().from(ingredients).where(eq(ingredients.userId, userId));
      const byId = new Map(catalogue.map((item) => [item.id, item]));
      const byName = new Map<string, (typeof catalogue)[number]>();
      for (const item of catalogue) {
        byName.set(item.name.toLowerCase(), item);
        for (const alias of item.aliases) byName.set(alias.toLowerCase(), item);
      }

      const problems: string[] = [];
      const rows = items.map((item, index) => {
        const at = `Item ${index + 1}`;
        const ingredient = item.ingredient_id
          ? byId.get(item.ingredient_id)
          : item.ingredient
            ? byName.get(item.ingredient.toLowerCase())
            : undefined;

        if (item.ingredient_id !== undefined && ingredient === undefined) {
          problems.push(`${at}: no ingredient with id ${item.ingredient_id}.`);
        }
        if (
          item.ingredient_id === undefined &&
          item.ingredient !== undefined &&
          ingredient === undefined
        ) {
          problems.push(`${at}: no ingredient or alias named "${item.ingredient}".`);
        }

        const label = item.label ?? ingredient?.name;
        if (label === undefined || label === "") {
          problems.push(`${at}: give a label or a catalogue ingredient.`);
        }

        const parsedUnit = item.unit === undefined ? null : parseUnit(item.unit);
        if (item.unit !== undefined && parsedUnit === null) {
          problems.push(`${at}: "${item.unit}" is not a unit Larder knows.`);
        }
        const pack =
          ingredient === undefined
            ? null
            : buyPackFor({
                id: ingredient.id,
                name: ingredient.name,
                stockUnit: ingredient.stockUnit as UnitCode,
                gramsPer: ingredient.gramsPer ?? undefined,
                defaultBuySize: ingredient.defaultBuySize,
                defaultBuyUnit: ingredient.defaultBuyUnit,
              });
        const unit =
          parsedUnit ??
          (ingredient === undefined ? null : baseUnitFor(ingredient.stockUnit as UnitCode));

        return {
          ingredientId: ingredient?.id ?? null,
          label: label ?? "",
          quantity: item.quantity ?? pack?.baseSize ?? null,
          unit,
          note: item.note ?? (item.quantity === undefined && pack ? packNote(1, pack) : null),
        };
      });

      if (problems.length > 0) return text({ error: problems, added: [] });

      const list = await getOpenList(userId);
      await db.insert(shoppingItems).values(
        rows.map((row) => ({
          ...row,
          listId: list.id,
          origin: "manual" as const,
          status: "pending" as const,
        })),
      );

      revalidatePath("/shop");
      return text({
        list: list.name,
        added: rows.map((row) => ({
          label: row.label,
          quantity: row.quantity,
          unit: row.unit,
        })),
      });
    },
  );

  server.registerTool(
    "list_equipment",
    {
      title: "List equipment",
      description:
        "Non-food kit in the pantry: tins, trays, tools and their sizes. Check this before proposing a recipe that needs specific equipment.",
      inputSchema: {},
    },
    async () => text(await listEquipment(userId)),
  );

  server.registerTool(
    "list_ingredients",
    {
      title: "List ingredients",
      description:
        "Search the ingredient catalogue by name or alias. Use this before saving a recipe so every line resolves to a real id and stock unit.",
      inputSchema: {
        query: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    async ({ query, limit }) => {
      const rows = await getDb()
        .select({
          id: ingredients.id,
          name: ingredients.name,
          stockUnit: ingredients.stockUnit,
          category: categories.name,
          aliases: ingredients.aliases,
          gramsPer: ingredients.gramsPer,
          defaultBuySize: ingredients.defaultBuySize,
          defaultBuyUnit: ingredients.defaultBuyUnit,
        })
        .from(ingredients)
        .innerJoin(categories, eq(ingredients.categoryId, categories.id))
        .where(eq(ingredients.userId, userId));

      const needle = query?.trim().toLowerCase();
      const filtered = rows.filter(
        (row) =>
          needle === undefined ||
          needle === "" ||
          row.name.toLowerCase().includes(needle) ||
          (row.aliases ?? []).some((alias) => alias.toLowerCase().includes(needle)),
      );

      return text(
        filtered.slice(0, limit ?? 50).map((row) => ({
          id: row.id,
          name: row.name,
          stock_unit: row.stockUnit,
          category: row.category,
          aliases: row.aliases,
          grams_per: row.gramsPer ?? null,
          default_buy:
            row.defaultBuySize === null
              ? null
              : { size: row.defaultBuySize, unit: row.defaultBuyUnit ?? row.stockUnit },
          measure_units: entryUnits({
            id: row.id,
            name: row.name,
            stockUnit: row.stockUnit as UnitCode,
            gramsPer: (row.gramsPer as Partial<Record<UnitCode, number>> | null) ?? undefined,
          }),
        })),
      );
    },
  );

  server.registerTool(
    "create_ingredient",
    {
      title: "Create an ingredient",
      description:
        "Add one ingredient to the catalogue. Idempotent by name: if it already exists, the gram weights you pass are merged into it, so this also repairs a hintless ingredient. Choose the unit you would actually count it in at home, and give gram weights for the units a recipe measures it in (cups, spoons, pieces).",
      inputSchema: {
        name: z.string().min(1).max(80),
        stock_unit: z.string().min(1).max(16),
        category: z
          .string()
          .min(1)
          .max(40)
          .optional()
          .describe("Category name; created if it does not exist yet"),
        grams_per_unit: z
          .number()
          .positive()
          .max(100_000)
          .optional()
          .describe("Grams per one stock unit, e.g. 150 for an onion or 3 for a garlic clove"),
        grams_per: z
          .record(z.string().min(1).max(16), z.number().positive().max(100_000))
          .optional()
          .describe(
            "Grams for one of another unit, e.g. { cup: 120, tbsp: 8 } for flour. This is what lets a gram-stocked ingredient be measured in cups. Passing this for an existing ingredient updates its weights.",
          ),
      },
    },
    async ({ name, stock_unit, category, grams_per_unit, grams_per }) => {
      let unit: UnitCode;
      try {
        unit = assertUnitCode(stock_unit);
      } catch {
        return text({ error: `Unknown unit: ${stock_unit}` });
      }

      const gramsPer: Record<string, number> = {};
      for (const [writtenUnit, grams] of Object.entries(grams_per ?? {})) {
        const hintUnit = parseUnit(writtenUnit);
        if (hintUnit === null) return text({ error: `Unknown unit: ${writtenUnit}` });
        gramsPer[hintUnit] = grams;
      }

      const slug = slugify(name);
      if (slug === "") return text({ error: "That name has no letters or numbers." });

      const db = getDb();
      const [existing] = await db
        .select({
          id: ingredients.id,
          name: ingredients.name,
          stockUnit: ingredients.stockUnit,
          category: categories.name,
          gramsPer: ingredients.gramsPer,
        })
        .from(ingredients)
        .innerJoin(categories, eq(ingredients.categoryId, categories.id))
        .where(and(eq(ingredients.userId, userId), eq(ingredients.slug, slug)))
        .limit(1);
      if (existing) {
        const merged: Record<string, number> = {
          ...(existing.gramsPer ?? {}),
          ...gramsPer,
        };
        if (grams_per_unit !== undefined) merged[existing.stockUnit] = grams_per_unit;

        const changed = JSON.stringify(merged) !== JSON.stringify(existing.gramsPer ?? {});
        if (changed) {
          await db
            .update(ingredients)
            .set({ gramsPer: merged })
            .where(eq(ingredients.id, existing.id));
        }

        return text({
          id: existing.id,
          name: existing.name,
          stock_unit: existing.stockUnit,
          category: existing.category,
          grams_per: changed ? merged : (existing.gramsPer ?? null),
          existed: true,
          updated: changed,
        });
      }

      if (grams_per_unit !== undefined) gramsPer[unit] = grams_per_unit;

      const chosen = await ensureCategory(userId, category ?? "Other");
      const [created] = await db
        .insert(ingredients)
        .values({
          userId,
          name: name.trim(),
          slug,
          categoryId: chosen.id,
          stockUnit: unit,
          gramsPer: Object.keys(gramsPer).length > 0 ? gramsPer : null,
          shelfLifeDays:
            chosen.slug === "frozen"
              ? 180
              : chosen.slug === "dry" || chosen.slug === "tins"
                ? 730
                : 7,
        })
        .returning();

      if (!created) return text({ error: "Could not create that ingredient." });

      return text({
        id: created.id,
        name: created.name,
        stock_unit: created.stockUnit,
        category: chosen.name,
        existed: false,
      });
    },
  );

  server.registerTool(
    "create_recipe",
    {
      title: "Save a recipe",
      description:
        "Save a recipe the human has approved. Every line must resolve to a catalogue ingredient; unresolved names come back so you can ask or create them. Units may be written as cups, tablespoons, grams, etc.; common spellings are normalised and must convert to the ingredient's stock unit.",
      inputSchema: {
        title: z.string().min(1).max(120),
        servings: z.number().int().min(1).max(24),
        source_url: z.url().optional().describe("Where you found it"),
        ai_notes: z
          .string()
          .max(4000)
          .optional()
          .describe(
            "Planning instructions for an agent, e.g. 'Serve with a salad, so plan two dishes for this meal'.",
          ),
        steps: z
          .union([z.string(), z.array(z.string())])
          .optional()
          .describe("Markdown steps"),
        ingredients: z.array(recipeLineInput).min(1).max(60),
      },
    },
    async ({ title, servings, source_url, ai_notes, steps, ingredients: lines }) => {
      const db = getDb();
      const resolvedResult = await resolveRecipeLines(userId, lines);
      if ("error" in resolvedResult) return text(resolvedResult.error);
      const resolved = resolvedResult.resolved;

      const stepList = stepsToText(steps) ?? [];

      const recipeId = await db.transaction(async (tx) => {
        const [recipe] = await tx
          .insert(recipes)
          .values({
            userId,
            title: title.trim(),
            servings,
            sourceUrl: source_url ?? null,
            steps: stepList,
            aiNotes: ai_notes?.trim() || null,
            createdBy: "agent",
          })
          .returning({ id: recipes.id });
        if (!recipe) throw new Error("Could not save the recipe");

        await tx.insert(recipeIngredients).values(
          resolved.map((line, index) => ({
            recipeId: recipe.id,
            ingredientId: line.item.id,
            rawText: `${line.quantity} ${line.unit} ${line.item.name}${line.note ? ` (${line.note})` : ""}`,
            quantity: line.quantity,
            unit: line.unit,
            note: line.note ?? null,
            isOptional: line.optional ?? false,
            sortOrder: index,
            parseStatus: "ok",
          })),
        );

        return recipe.id;
      });

      revalidatePath("/recipes");

      return text({
        recipe_id: recipeId,
        title,
        lines: resolved.length,
        source_url: source_url ?? null,
        next: "Add it to a draft with create_meal_plan, then ask the human to activate it.",
      });
    },
  );

  server.registerTool(
    "update_recipe",
    {
      title: "Edit a recipe",
      description:
        "Edit an existing recipe. Send only what changes. If `ingredients` is present it replaces every line, with the same ingredient matching and unit conversion rules as create_recipe; otherwise the existing lines are kept.",
      inputSchema: {
        recipe_id: z.uuid(),
        title: z.string().min(1).max(120).optional(),
        servings: z.number().int().min(1).max(24).optional(),
        source_url: z.url().nullable().optional().describe("Pass null to clear the source"),
        ai_notes: z
          .string()
          .max(4000)
          .nullable()
          .optional()
          .describe("Pass null to clear the notes"),
        steps: z
          .union([z.string(), z.array(z.string())])
          .optional()
          .describe("Replaces the method when present; an empty value clears it"),
        ingredients: z
          .array(recipeLineInput)
          .min(1)
          .max(60)
          .optional()
          .describe("Replaces every ingredient line when present"),
      },
    },
    async ({ recipe_id, title, servings, source_url, ai_notes, steps, ingredients: lines }) => {
      if (
        title === undefined &&
        servings === undefined &&
        source_url === undefined &&
        ai_notes === undefined &&
        steps === undefined &&
        lines === undefined
      ) {
        return text({ error: "Give at least one field to update." });
      }

      const db = getDb();
      const [existing] = await db
        .select()
        .from(recipes)
        .where(and(eq(recipes.id, recipe_id), eq(recipes.userId, userId)))
        .limit(1);
      if (!existing) return text({ error: "Recipe not found" });

      let resolved: ResolvedRecipeLine[] | null = null;
      if (lines !== undefined) {
        const result = await resolveRecipeLines(userId, lines);
        if ("error" in result) return text(result.error);
        resolved = result.resolved;
      }

      const update: Partial<typeof recipes.$inferInsert> = {};
      if (title !== undefined) update.title = title.trim();
      if (servings !== undefined) update.servings = servings;
      if (source_url !== undefined) update.sourceUrl = source_url?.trim() || null;
      if (ai_notes !== undefined) update.aiNotes = ai_notes?.trim() || null;
      if (steps !== undefined) update.steps = stepsToText(steps) ?? [];

      await db.transaction(async (tx) => {
        if (Object.keys(update).length > 0) {
          await tx.update(recipes).set(update).where(eq(recipes.id, existing.id));
        }

        if (resolved !== null) {
          await tx.delete(recipeIngredients).where(eq(recipeIngredients.recipeId, existing.id));
          await tx.insert(recipeIngredients).values(
            resolved.map((line, index) => ({
              recipeId: existing.id,
              ingredientId: line.item.id,
              rawText: `${line.quantity} ${line.unit} ${line.item.name}${line.note ? ` (${line.note})` : ""}`,
              quantity: line.quantity,
              unit: line.unit,
              note: line.note ?? null,
              isOptional: line.optional ?? false,
              sortOrder: index,
              parseStatus: "ok",
            })),
          );
        }
      });

      revalidatePath("/recipes");
      revalidatePath(`/recipes/${existing.id}`);
      revalidatePath("/plan");

      return text({
        recipe_id: existing.id,
        title: update.title ?? existing.title,
        updated: [
          ...(title === undefined ? [] : ["title"]),
          ...(servings === undefined ? [] : ["servings"]),
          ...(source_url === undefined ? [] : ["source_url"]),
          ...(ai_notes === undefined ? [] : ["ai_notes"]),
          ...(steps === undefined ? [] : ["steps"]),
          ...(resolved === null ? [] : ["ingredients"]),
        ],
        lines: resolved?.length ?? null,
        ai_notes: update.aiNotes === undefined ? (existing.aiNotes ?? null) : update.aiNotes,
      });
    },
  );

  server.registerTool(
    "create_meal_plan",
    {
      title: "Create a draft meal plan",
      description:
        "Propose meals for a week. Saved as a DRAFT: it does not affect shopping or cooking until the human activates it. A day and slot may hold more than one dish (a main and a side); the slots you target are replaced, other slots are left alone. To remove extra rows from an existing draft without retargeting a whole slot, call get_week_plan and delete_meal_plan_entries.",
      inputSchema: {
        week_start: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Monday of the week; defaults to this week"),
        note: z.string().max(500).optional().describe("Why this plan, in one or two sentences"),
        entries: z
          .array(
            z.object({
              day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
              slot: z.enum(["breakfast", "lunch", "dinner"]),
              kind: z.enum(["recipe", "leftover"]).default("recipe"),
              recipe_id: z.uuid().optional(),
              portions: z.number().min(0.5).max(24),
            }),
          )
          .min(1)
          .max(42),
      },
    },
    async ({ week_start, note, entries }) => {
      const db = getDb();
      const week = week_start ?? currentWeek();

      const outside = entries.filter((entry) => {
        const offset = daysBetween(week, entry.day);
        return offset < 0 || offset > 6;
      });
      if (outside.length > 0) return text({ error: "Every day must fall inside that week." });

      const missingRecipe = entries.filter(
        (entry) =>
          (entry.kind === "recipe" || entry.kind === "leftover") && entry.recipe_id === undefined,
      );
      if (missingRecipe.length > 0) {
        return text({ error: "Every entry needs a recipe_id." });
      }

      const recipeIds = [
        ...new Set(entries.flatMap((entry) => (entry.recipe_id ? [entry.recipe_id] : []))),
      ];
      const owned = await db
        .select({ id: recipes.id })
        .from(recipes)
        .where(eq(recipes.userId, userId));
      const ownedIds = new Set(owned.map((recipe) => recipe.id));
      const foreign = recipeIds.filter((id) => !ownedIds.has(id));
      if (foreign.length > 0) return text({ error: "One or more recipes aren't in the library." });

      const planId = await ensurePlan(userId, week);

      const targets = new Map<string, { day: string; slot: "breakfast" | "lunch" | "dinner" }>();
      for (const entry of entries) {
        targets.set(`${entry.day}:${entry.slot}`, { day: entry.day, slot: entry.slot });
      }

      await db.transaction(async (tx) => {
        await tx
          .update(mealPlans)
          .set({ status: "draft", createdBy: "agent", notes: note ?? null })
          .where(eq(mealPlans.id, planId));

        // Replace the slots this draft targets. Batches are untouched: a
        // planned leftover meal is a claim on a batch, not a portion taken out
        // of it — eating is what lowers the batch.
        for (const target of targets.values()) {
          await tx
            .delete(mealPlanEntries)
            .where(
              and(
                eq(mealPlanEntries.planId, planId),
                eq(mealPlanEntries.day, target.day),
                eq(mealPlanEntries.slot, target.slot),
                eq(mealPlanEntries.status, "planned"),
              ),
            );
        }

        for (const [index, entry] of entries.entries()) {
          await tx.insert(mealPlanEntries).values({
            planId,
            day: entry.day,
            slot: entry.slot,
            kind: entry.kind,
            recipeId: entry.recipe_id ?? null,
            leftoverId: null,
            portions: entry.portions,
            status: "planned",
            createdBy: "agent",
            sortOrder: index,
          });
        }
      });

      await rebalanceReservations(userId);
      revalidatePath("/plan");
      revalidatePath(`/plan/${week}`);

      return text({
        week,
        status: "draft",
        entries_written: entries.length,
        next: "Ask the human to open the Plan tab and activate or discard the draft.",
      });
    },
  );

  server.registerTool(
    "delete_meal_plan_entries",
    {
      title: "Delete draft meal plan entries",
      description:
        "Remove specific rows from a DRAFT week plan. Only agent-created, still-planned entries can be deleted; active plans, cooked rows and entries the human added are protected. Call get_week_plan first and pass the entry_id values. This deletes exactly those rows and leaves the rest of the draft intact.",
      inputSchema: {
        week_start: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Monday of the week; defaults to this week"),
        entry_ids: z
          .array(z.uuid())
          .min(1)
          .max(42)
          .describe("entry_id values returned by get_week_plan"),
      },
    },
    async ({ week_start, entry_ids }) => {
      const week = week_start ?? currentWeek();
      const ids = [...new Set(entry_ids)];
      const db = getDb();

      const [plan] = await db
        .select({ id: mealPlans.id, status: mealPlans.status })
        .from(mealPlans)
        .where(and(eq(mealPlans.userId, userId), eq(mealPlans.weekStart, week)))
        .limit(1);
      if (!plan) return text({ error: `There is no plan for ${week}.` });
      if (plan.status !== "draft") {
        return text({
          error: `The week ${week} is ${plan.status}, not a draft. Only a draft plan can be edited by an agent; ask the human to make the change in the Plan tab.`,
        });
      }

      const rows = await db
        .select({
          id: mealPlanEntries.id,
          day: mealPlanEntries.day,
          slot: mealPlanEntries.slot,
          portions: mealPlanEntries.portions,
          status: mealPlanEntries.status,
          createdBy: mealPlanEntries.createdBy,
          recipeTitle: recipes.title,
          leftoverLabel: leftovers.label,
        })
        .from(mealPlanEntries)
        .leftJoin(recipes, eq(mealPlanEntries.recipeId, recipes.id))
        .leftJoin(leftovers, eq(mealPlanEntries.leftoverId, leftovers.id))
        .where(and(eq(mealPlanEntries.planId, plan.id), inArray(mealPlanEntries.id, ids)));

      const found = new Set(rows.map((row) => row.id));
      const missing = ids.filter((id) => !found.has(id));
      if (missing.length > 0) {
        return text({
          error: "Nothing was deleted: some entry ids are not in this week's plan.",
          missing_entry_ids: missing,
        });
      }

      const protectedRows = rows.filter(
        (row) => row.status !== "planned" || row.createdBy !== "agent",
      );
      if (protectedRows.length > 0) {
        return text({
          error: "Nothing was deleted: agents may only remove their own planned rows from a draft.",
          protected_entries: protectedRows.map((row) => ({
            entry_id: row.id,
            day: row.day,
            slot: row.slot,
            status: row.status,
            created_by: row.createdBy,
          })),
        });
      }

      const deleted = await db.transaction(async (tx) => {
        // Re-check under a row lock: activating the plan while this request is
        // in flight must win, so an active week never loses rows.
        const [current] = await tx
          .select({ status: mealPlans.status })
          .from(mealPlans)
          .where(eq(mealPlans.id, plan.id))
          .for("update")
          .limit(1);
        if (current?.status !== "draft") return false;

        await tx
          .delete(mealPlanEntries)
          .where(
            and(
              eq(mealPlanEntries.planId, plan.id),
              inArray(mealPlanEntries.id, ids),
              eq(mealPlanEntries.createdBy, "agent"),
              eq(mealPlanEntries.status, "planned"),
            ),
          );
        return true;
      });

      if (!deleted) {
        return text({
          error: "Nothing was deleted: the plan was no longer a draft.",
        });
      }

      await rebalanceReservations(userId);
      revalidatePath(`/plan/${week}`);
      revalidatePath("/plan");

      return text({
        week,
        status: "draft",
        deleted: rows.map((row) => ({
          entry_id: row.id,
          day: row.day,
          slot: row.slot,
          title: row.recipeTitle ?? row.leftoverLabel ?? "Meal",
          portions: row.portions,
        })),
        deleted_count: rows.length,
        next: "The draft is still a draft. Read it back with get_week_plan, then ask the human to activate it.",
      });
    },
  );

  return server;
}
