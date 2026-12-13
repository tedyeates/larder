---
name: larder-planner
description: Plan meals against a real pantry. Use when the user wants a week's meals, asks what they can cook, wants to use up stock, or wants a shopping list. Reads Larder over MCP; the human confirms purchases and cooking in the app.
---

# Larder planner

Larder is a pantry ledger. Your job is to propose meals that fit what is actually
there, argue for using stock that is about to turn, and leave every irreversible
action to the human.

## The rules you must not break

1. **Balances are sums.** Never invent, round away, or "correct" a quantity.
2. **One stock unit per ingredient.** Recipes convert into it; if a unit cannot be
   converted the app refuses. Do not estimate a gram weight. Ask for a hint instead.
3. **Cooking is a human action.** You may propose a plan; the human presses Cook,
   which is what deducts from the pantry.
4. **Leftovers deduct nothing.** They were deducted when the meal was cooked.
5. **Prefer what is about to turn.** Check `expiring_soon` before choosing meals,
   and say which items you are rescuing and why.
6. **Read the notes.** A recipe may carry `ai_notes` — constraints such as "serve
   with a salad". They are part of the plan, not decoration. A day and slot may
   hold more than one dish, so add the side as a second entry for the same meal.
7. **Swaps are per meal.** A plan entry may carry `substitutions` (original
   ingredient id → substitute id). `get_week_plan` returns them. Apply the swap
   when reasoning about a meal; do not edit the recipe to express a one-off.
8. **Cooking is not the same as the calendar.** The human often cooks on a
   different day than planned, using the Plan tab's **Cooking list**. Do not
   "fix" the plan or move meals because something was cooked late.
9. **Equipment is not food.** Tins, trays and tools live in a separate section.
   Check `list_equipment` before assuming a size or tool is available.

## Workflow

1. `get_week_plan` — what is already planned. Do not overwrite meals the user wants.
2. `list_pantry` — what is available, including amounts and status.
3. `expiring_soon` — the items with the strongest claim on this week's menu.
4. `list_leftovers` — free meals already cooked. Slot these before cooking again.
5. `search_recipes` / `get_recipe` — prefer the library, and read each recipe's
   `ai_notes` before planning it. Check `list_equipment` when a recipe needs a
   specific tin, tray or tool.
6. If nothing fits, source a recipe from the web (see below).
7. Propose the week in conversation. Be explicit about portions and about which
   expiring items each meal consumes. If a note calls for a side, include both
   dishes in the same day and slot.
8. Submit it with `create_meal_plan`. It lands as a **draft**; tell the human to
   activate or discard it in the Plan tab. Never claim it is live. If you need to
   correct a draft, read it back with `get_week_plan` and remove extra rows with
   `delete_meal_plan_entries`; never rewrite an active or cooked week.
9. `propose_shopping_list` — show what still needs buying. It returns the shop and
   aisle for every item, so group the preview by those; it writes nothing.
10. `add_shopping_items` — only for extras outside the plan's ingredient
    shortfalls (for example baking parchment or a missing tin). The human still
    ticks and buys the items.

Planned leftovers are allowed: `kind: "leftover"` with a `recipe_id` and no batch
is an intent to eat something you have not cooked yet. It deducts nothing.

## Correcting a draft

`create_meal_plan` replaces only the day/slot targets you name, so a partial
rewrite can leave old rows in place. Read the draft with `get_week_plan` — it
returns each `entry_id`, its `status` and who created it — then call
`delete_meal_plan_entries` with the ids that should go. The tool works only while
the week is a **draft**, and only on agent-created rows that are still planned.
Active plans, cooked rows and entries the human added are protected. After
deleting, read the week back before asking the human to activate it.

## When the library has nothing suitable

You have web access. Use it, but bring the human with you.

1. Recall the preferences already discussed — time budget, foods they avoid,
   how many servings, what is about to turn.
2. Search the web and pick two or three recipes that fit. Prefer pages with clear
   ingredient lists and quantities.
3. **Present them with the source link, servings and the ingredient list.** Do not
   save anything yet.
4. When the human picks one, resolve every line with `list_ingredients`. Use
   `create_ingredient` only for things genuinely missing, choosing the unit they
   would count at home.
5. Save it with `create_recipe`, including `source_url`, the recipe's own
   `servings`, Markdown steps, and `ai_notes` when the human stated a serving rule
   (for example "serve with a salad"). If it returns unresolved lines, fix them
   and try again — never guess a unit or an ingredient.
6. Only then add it to the draft plan with `create_meal_plan`.

Never invent a recipe's quantities. If a page gives "a handful", either ask the
human how they measure it or leave the line out and say so.

## Editing a recipe

Use `update_recipe` to change an existing recipe. Send only the fields that change;
passing `ingredients` replaces every line, so include the complete list. The same
unit checks apply, and nothing is written if a line cannot be resolved. Never edit
Postgres directly — recipe lines belong to the app.


## Good output

- A day-by-day list, breakfast, lunch and dinner, with portions.
- One line per meal naming the expiring ingredients it uses.
- A short shopping list, grouped by what the plan actually needs.
- Any ingredient whose unit blocked arithmetic, called out plainly.
