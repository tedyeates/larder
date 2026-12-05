import Link from "next/link";
import { redirect } from "next/navigation";
import { CookList } from "@/components/cook-list";
import { WeekBoard } from "@/components/week-board";
import { addDays, todayIso } from "@/domain/dates";
import { auth } from "@/lib/auth/server";
import {
  currentWeek,
  derivePlannedCooks,
  listIngredientOptions,
  listLeftovers,
  listRecipeOptions,
  listSwapLines,
  loadWeek,
  summarizePlan,
  weekDays,
} from "@/lib/plan";
import { getOrCreateAppUser } from "@/lib/users";

export const dynamic = "force-dynamic";

const WEEK_LABEL = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

export default async function WeekPage({
  params,
  searchParams,
}: {
  params: Promise<{ week: string }>;
  searchParams: Promise<{ view?: string | string[] }>;
}) {
  const [{ week }, query] = await Promise.all([params, searchParams]);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) redirect(`/plan/${currentWeek()}`);

  // The cooking list is the everyday view; the board is for planning.
  const view = query.view === "board" ? "board" : "cooks";
  const viewSuffix = view === "board" ? "?view=board" : "";

  const { data: session } = await auth.getSession();
  if (!session?.user) redirect("/auth/sign-in");

  const user = await getOrCreateAppUser({
    id: session.user.id,
    email: session.user.email,
    name: session.user.name,
  });

  const [plan, recipes, leftovers, swapLines, swapIngredients] = await Promise.all([
    loadWeek(user.id, week),
    listRecipeOptions(user.id),
    listLeftovers(user.id, { includeReserved: view === "cooks" }),
    listSwapLines(user.id),
    listIngredientOptions(user.id),
  ]);

  const days = weekDays(week);
  const first = days[0];
  const last = days[6];
  const plannedCooks = derivePlannedCooks(plan.entries);
  const summary = summarizePlan(plan.entries);

  return (
    <main className="mx-auto max-w-3xl px-5 pt-8 pb-28 sm:px-6">
      <header className="mb-5 flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Plan</h1>
          <p className="text-sm text-neutral-500">
            {first && last
              ? `${WEEK_LABEL.format(new Date(`${first}T00:00:00Z`))} – ${WEEK_LABEL.format(new Date(`${last}T00:00:00Z`))}`
              : week}
          </p>
        </div>
        <div className="flex gap-2 text-sm">
          <Link
            href={`/plan/${addDays(week, -7)}${viewSuffix}`}
            className="rounded-lg border border-neutral-300 px-2.5 py-1 dark:border-neutral-700"
          >
            ←
          </Link>
          <Link
            href={`/plan/${addDays(week, 7)}${viewSuffix}`}
            className="rounded-lg border border-neutral-300 px-2.5 py-1 dark:border-neutral-700"
          >
            →
          </Link>
        </div>
      </header>

      <div className="mb-5 grid grid-cols-2 gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-900">
        <Link
          href={`/plan/${week}`}
          aria-current={view === "cooks" ? "page" : undefined}
          className={`rounded-md px-3 py-1.5 text-center text-sm ${
            view === "cooks"
              ? "bg-white font-medium shadow-sm dark:bg-neutral-800"
              : "text-neutral-500"
          }`}
        >
          Cooking list
        </Link>
        <Link
          href={`/plan/${week}?view=board`}
          aria-current={view === "board" ? "page" : undefined}
          className={`rounded-md px-3 py-1.5 text-center text-sm ${
            view === "board"
              ? "bg-white font-medium shadow-sm dark:bg-neutral-800"
              : "text-neutral-500"
          }`}
        >
          Plan board
        </Link>
      </div>

      {view === "cooks" ? (
        <CookList entries={plan.entries} batches={leftovers} today={todayIso()} />
      ) : (
        <WeekBoard
          week={week}
          days={days}
          status={plan.status}
          entries={plan.entries}
          recipes={recipes}
          leftovers={leftovers}
          plannedCooks={plannedCooks}
          summary={summary}
          today={todayIso()}
          swapLines={swapLines}
          swapIngredients={swapIngredients}
        />
      )}
    </main>
  );
}
