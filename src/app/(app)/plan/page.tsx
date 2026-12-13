import { redirect } from "next/navigation";
import { currentWeek } from "@/lib/plan";

// The shared tab bar reads the URL's search params, so keep this redirect out
// of static prerendering.
export const dynamic = "force-dynamic";

export default function PlanIndexPage() {
  redirect(`/plan/${currentWeek()}`);
}
