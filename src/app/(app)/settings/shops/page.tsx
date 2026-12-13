import Link from "next/link";
import { redirect } from "next/navigation";
import { ShopSettings } from "@/components/shop-settings";
import { auth } from "@/lib/auth/server";
import { listIngredientLocations, listShops } from "@/lib/shops";
import { getOrCreateAppUser } from "@/lib/users";

export const dynamic = "force-dynamic";

export default async function ShopSettingsPage() {
  const { data: session } = await auth.getSession();
  if (!session?.user) redirect("/auth/sign-in");

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });

  const [shops, ingredients] = await Promise.all([
    listShops(user.id),
    listIngredientLocations(user.id),
  ]);

  return (
    <main className="mx-auto max-w-3xl px-5 pt-8 pb-28 sm:px-6">
      <Link href="/shop" className="text-sm text-neutral-500 hover:underline">
        ← Shop
      </Link>

      <header className="mt-3 mb-6 space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Shops &amp; aisles</h1>
        <p className="text-sm text-neutral-500">
          Set the shops you use, their aisle walk order, and where each ingredient lives. The
          shopping list sorts by the selected shop&apos;s aisle order.
        </p>
      </header>

      <ShopSettings shops={shops} ingredients={ingredients} />
    </main>
  );
}
