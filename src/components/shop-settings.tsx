"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useOptimistic, useState, useTransition } from "react";
import {
  createAisle,
  createShop,
  deleteAisle,
  deleteShop,
  moveAisle,
  moveShop,
  renameAisle,
  renameShop,
  setIngredientLocation,
} from "@/actions/shops";
import type { IngredientLocation, ShopWithAisles } from "@/lib/shops";

type LocationChange = {
  readonly ingredientId: string;
  readonly shopId: string | null;
  readonly aisleId: string | null;
};

function applyLocation(
  rows: readonly IngredientLocation[],
  change: LocationChange,
): IngredientLocation[] {
  return rows.map((row) =>
    row.id === change.ingredientId
      ? { ...row, shopId: change.shopId, aisleId: change.aisleId }
      : row,
  );
}

const BUTTON =
  "rounded-lg border border-neutral-300 px-3 py-1.5 text-sm text-neutral-600 disabled:opacity-40 dark:border-neutral-700 dark:text-neutral-300";
const INPUT =
  "w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900";

export function ShopSettings({
  shops,
  ingredients,
}: {
  shops: readonly ShopWithAisles[];
  ingredients: readonly IngredientLocation[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [locations, applyOptimisticLocation] = useOptimistic(ingredients, applyLocation);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newShop, setNewShop] = useState("");
  const [newAisles, setNewAisles] = useState<Record<string, string>>({});
  const [shopNames, setShopNames] = useState<Record<string, string>>({});
  const [aisleNames, setAisleNames] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");

  function run(action: () => Promise<{ error?: string; message?: string }>) {
    setError(null);
    setMessage(null);
    startTransition(async () => {
      const result = await action();
      setError(result.error ?? null);
      setMessage(result.error ? null : (result.message ?? null));
      if (!result.error) router.refresh();
    });
  }

  function addShop(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newShop.trim();
    if (name === "") return;
    run(async () => {
      const result = await createShop(name);
      if (!result.error) setNewShop("");
      return result;
    });
  }

  function addAisle(event: FormEvent<HTMLFormElement>, shopId: string) {
    event.preventDefault();
    const name = (newAisles[shopId] ?? "").trim();
    if (name === "") return;
    run(async () => {
      const result = await createAisle({ shopId, name });
      if (!result.error) setNewAisles((current) => ({ ...current, [shopId]: "" }));
      return result;
    });
  }

  function changeLocation(row: IngredientLocation, shopId: string, aisleId: string) {
    const nextShop = shopId === "" ? null : shopId;
    const nextAisle = nextShop === null || aisleId === "" ? null : aisleId;
    run(async () => {
      applyOptimisticLocation({ ingredientId: row.id, shopId: nextShop, aisleId: nextAisle });
      return setIngredientLocation({
        ingredientId: row.id,
        shopId: nextShop,
        aisleId: nextAisle,
      });
    });
  }

  const filtered = locations.filter((row) => {
    const needle = query.trim().toLowerCase();
    return needle === "" || row.name.toLowerCase().includes(needle);
  });

  return (
    <div className="space-y-8">
      {message !== null && (
        <p
          role="status"
          className="rounded-lg bg-neutral-100 px-3 py-2 text-sm dark:bg-neutral-900"
        >
          {message}
        </p>
      )}
      {error !== null && (
        <p
          role="alert"
          className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300"
        >
          {error}
        </p>
      )}

      <section className="space-y-3">
        <div>
          <h2 className="text-sm font-medium">Shops</h2>
          <p className="text-xs text-neutral-500">
            The order here is the order the shopping list uses. Aisles are edited inside each shop.
          </p>
        </div>

        <form onSubmit={addShop} className="flex gap-2">
          <input
            value={newShop}
            onChange={(event) => setNewShop(event.target.value)}
            placeholder="Add a shop"
            aria-label="New shop name"
            className={INPUT}
          />
          <button type="submit" disabled={pending || newShop.trim() === ""} className={BUTTON}>
            Add shop
          </button>
        </form>

        <ul className="space-y-3">
          {shops.map((shop, shopIndex) => (
            <li
              key={shop.id}
              className="rounded-xl border border-neutral-200 p-3 dark:border-neutral-800"
            >
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={shopNames[shop.id] ?? shop.name}
                  onChange={(event) =>
                    setShopNames((current) => ({ ...current, [shop.id]: event.target.value }))
                  }
                  aria-label={`Name for ${shop.name}`}
                  className={`${INPUT} min-w-40 flex-1`}
                />
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    const name = (shopNames[shop.id] ?? shop.name).trim();
                    if (name === "" || name === shop.name) return;
                    run(() => renameShop({ shopId: shop.id, name }));
                  }}
                  className={BUTTON}
                >
                  Save
                </button>
                <button
                  type="button"
                  disabled={pending || shopIndex === 0}
                  onClick={() => run(() => moveShop({ shopId: shop.id, direction: "up" }))}
                  aria-label={`Move ${shop.name} up`}
                  className={BUTTON}
                >
                  ↑
                </button>
                <button
                  type="button"
                  disabled={pending || shopIndex === shops.length - 1}
                  onClick={() => run(() => moveShop({ shopId: shop.id, direction: "down" }))}
                  aria-label={`Move ${shop.name} down`}
                  className={BUTTON}
                >
                  ↓
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    if (
                      window.confirm(
                        `Delete ${shop.name}? Its aisles go away and its ingredients become unassigned.`,
                      )
                    ) {
                      run(() => deleteShop(shop.id));
                    }
                  }}
                  className={`${BUTTON} text-red-600 dark:text-red-400`}
                >
                  Delete
                </button>
              </div>

              <div className="mt-3 space-y-2 border-t border-neutral-200 pt-3 dark:border-neutral-800">
                <h3 className="text-xs font-medium tracking-wide text-neutral-500 uppercase">
                  Aisles in walk order
                </h3>
                <ul className="space-y-1.5">
                  {shop.aisles.map((aisle, aisleIndex) => (
                    <li key={aisle.id} className="flex flex-wrap items-center gap-2">
                      <span className="w-6 text-xs tabular-nums text-neutral-400">
                        {aisleIndex + 1}
                      </span>
                      <input
                        value={aisleNames[aisle.id] ?? aisle.name}
                        onChange={(event) =>
                          setAisleNames((current) => ({
                            ...current,
                            [aisle.id]: event.target.value,
                          }))
                        }
                        aria-label={`Name for ${aisle.name} aisle`}
                        className={`${INPUT} min-w-32 flex-1`}
                      />
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          const name = (aisleNames[aisle.id] ?? aisle.name).trim();
                          if (name === "" || name === aisle.name) return;
                          run(() => renameAisle({ aisleId: aisle.id, name }));
                        }}
                        className={BUTTON}
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        disabled={pending || aisleIndex === 0}
                        onClick={() => run(() => moveAisle({ aisleId: aisle.id, direction: "up" }))}
                        aria-label={`Move ${aisle.name} up`}
                        className={BUTTON}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={pending || aisleIndex === shop.aisles.length - 1}
                        onClick={() =>
                          run(() => moveAisle({ aisleId: aisle.id, direction: "down" }))
                        }
                        aria-label={`Move ${aisle.name} down`}
                        className={BUTTON}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          if (window.confirm(`Delete the ${aisle.name} aisle?`)) {
                            run(() => deleteAisle(aisle.id));
                          }
                        }}
                        className={`${BUTTON} text-red-600 dark:text-red-400`}
                      >
                        Delete
                      </button>
                    </li>
                  ))}
                </ul>

                <form onSubmit={(event) => addAisle(event, shop.id)} className="flex gap-2">
                  <input
                    value={newAisles[shop.id] ?? ""}
                    onChange={(event) =>
                      setNewAisles((current) => ({ ...current, [shop.id]: event.target.value }))
                    }
                    placeholder="Add an aisle"
                    aria-label={`New aisle in ${shop.name}`}
                    className={INPUT}
                  />
                  <button
                    type="submit"
                    disabled={pending || (newAisles[shop.id] ?? "").trim() === ""}
                    className={BUTTON}
                  >
                    Add
                  </button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="text-sm font-medium">Ingredient routing</h2>
          <p className="text-xs text-neutral-500">
            Choose where each ingredient is bought. The shopping list uses this to sort by aisle.
          </p>
        </div>

        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search ingredients"
          aria-label="Search ingredients for routing"
          className={INPUT}
        />

        <ul className="divide-y divide-neutral-200 overflow-hidden rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
          {filtered.map((row) => {
            const shop = shops.find((item) => item.id === row.shopId) ?? null;
            return (
              <li
                key={row.id}
                className="grid gap-2 px-3 py-2.5 sm:grid-cols-[1fr_10rem_12rem] sm:items-center"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{row.name}</p>
                  <p className="text-xs text-neutral-500">{row.category}</p>
                </div>
                <select
                  value={row.shopId ?? ""}
                  disabled={pending}
                  onChange={(event) => changeLocation(row, event.target.value, "")}
                  aria-label={`Shop for ${row.name}`}
                  className={INPUT}
                >
                  <option value="">No shop</option>
                  {shops.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <select
                  value={row.aisleId ?? ""}
                  disabled={pending || row.shopId === null}
                  onChange={(event) => changeLocation(row, row.shopId ?? "", event.target.value)}
                  aria-label={`Aisle for ${row.name}`}
                  className={INPUT}
                >
                  <option value="">No aisle</option>
                  {(shop?.aisles ?? []).map((aisle) => (
                    <option key={aisle.id} value={aisle.id}>
                      {aisle.name}
                    </option>
                  ))}
                </select>
              </li>
            );
          })}
        </ul>
        {filtered.length === 0 && (
          <p className="text-sm text-neutral-500">No ingredients match that search.</p>
        )}
      </section>
    </div>
  );
}
