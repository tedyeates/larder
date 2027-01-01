import { redirect } from "next/navigation";
import { ShoppingList } from "@/components/shopping-list";
import { TickTickSyncBar } from "@/components/ticktick-sync-bar";
import { auth } from "@/lib/auth/server";
import { listIngredientOptions } from "@/lib/catalogue";
import { currentWeek } from "@/lib/plan";
import { getOpenList, getShoppingMealUses, getShoppingRows } from "@/lib/shop";
import { listShops } from "@/lib/shops";
import { getTickTickSettings } from "@/lib/ticktick";
import { getOrCreateAppUser } from "@/lib/users";

export const dynamic = "force-dynamic";

export default async function ShopPage({
  searchParams,
}: {
  searchParams: Promise<{ shop?: string | string[] }>;
}) {
  const { data: session } = await auth.getSession();
  if (!session?.user) redirect("/auth/sign-in");

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });

  const list = await getOpenList(user.id);
  const week = currentWeek();
  const [rows, ingredients, ticktick, shops, query, mealUses] = await Promise.all([
    getShoppingRows(list.id),
    listIngredientOptions(user.id),
    getTickTickSettings(user.id),
    listShops(user.id),
    searchParams,
    getShoppingMealUses(user.id, week),
  ]);
  const requestedShop = typeof query.shop === "string" ? query.shop : null;
  const selectedShopId = shops.some((shop) => shop.id === requestedShop) ? requestedShop : null;

  return (
    <main className="mx-auto max-w-3xl px-5 pt-8 pb-28 sm:px-6">
      <header className="mb-5">
        <h1 className="text-2xl font-semibold tracking-tight">Shop</h1>
        <p className="text-sm text-neutral-500">
          Tick what you bought. It goes straight into the pantry.
        </p>
      </header>

      <TickTickSyncBar
        connected={Boolean(ticktick?.accessToken)}
        configured={Boolean(ticktick?.accessToken && ticktick.projectId)}
        projectName={ticktick?.projectName ?? null}
        lastSyncedAt={ticktick?.lastSyncedAt?.toISOString() ?? null}
      />

      <ShoppingList
        rows={rows}
        shops={shops}
        selectedShopId={selectedShopId}
        ingredients={ingredients}
        week={week}
        mealUses={mealUses}
      />
    </main>
  );
}
