import { requireManager } from "@/auth/session";
import { app } from "@/server/app";
import { LiftsTable } from "./lifts-table";

export const dynamic = "force-dynamic";

export default async function LiftsPage() {
  await requireManager();
  const { rules } = app();
  const [lifts, upcoming] = await Promise.all([rules.queries.listLifts(), rules.queries.upcomingReservationCounts(new Date())]);
  return <LiftsTable lifts={lifts} upcoming={upcoming} />;
}
