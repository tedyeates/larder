"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

const ITEMS = [
  { href: "/pantry", label: "Pantry" },
  { href: "/plan", label: "Plan" },
  { href: "/shop", label: "Shop" },
  { href: "/recipes", label: "Recipes" },
] as const;

const STORAGE_PREFIX = "larder:last-path:";

function isWithin(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * A fixed-size hint under the tapped tab. It only fades in if navigation takes
 * a moment, so a prefetched switch stays quiet and the nav never shifts.
 */
function PendingHint() {
  const { pending } = useLinkStatus();
  return (
    <span
      aria-hidden
      className={`mx-auto mt-0.5 block h-1 w-1 rounded-full bg-current transition-opacity duration-200 ${
        pending ? "opacity-60 delay-100" : "opacity-0"
      }`}
    />
  );
}

/**
 * Tabs remember the deepest page you were on in each section for this browser
 * session, so checking the pantry and coming back lands on the same recipe or
 * plan week. Tapping the active tab still returns to that section's root.
 */
export function AppNav() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [lastPaths, setLastPaths] = useState<Readonly<Record<string, string>>>({});

  const search = searchParams.toString();
  const currentPath = search === "" ? pathname : `${pathname}?${search}`;

  useEffect(() => {
    const next: Record<string, string> = {};

    for (const item of ITEMS) {
      const key = `${STORAGE_PREFIX}${item.href}`;
      if (!isWithin(pathname, item.href)) {
        const stored = window.sessionStorage.getItem(key);
        if (stored !== null) next[item.href] = stored;
        continue;
      }

      if (pathname === item.href) {
        // Going back to a section's root is a deliberate reset.
        window.sessionStorage.removeItem(key);
        continue;
      }

      window.sessionStorage.setItem(key, currentPath);
      next[item.href] = currentPath;
    }

    setLastPaths(next);
  }, [currentPath, pathname]);

  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-neutral-200 bg-white/90 pb-[env(safe-area-inset-bottom)] backdrop-blur dark:border-neutral-800 dark:bg-neutral-950/90">
      <ul className="mx-auto flex max-w-3xl">
        {ITEMS.map((item) => {
          const active = isWithin(pathname, item.href);
          return (
            <li key={item.href} className="flex-1">
              <Link
                href={active ? item.href : (lastPaths[item.href] ?? item.href)}
                aria-current={active ? "page" : undefined}
                className={`block py-3 text-center text-xs ${
                  active ? "font-medium text-neutral-900 dark:text-neutral-100" : "text-neutral-500"
                }`}
              >
                {item.label}
                <PendingHint />
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
