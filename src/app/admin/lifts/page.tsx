import { requireManager } from "@/auth/session";
import { can } from "@/reservation/permissions";
import { app } from "@/server/app";
import { LiftsTable } from "./lifts-table";

export const dynamic = "force-dynamic";

export default async function LiftsPage() {
  const viewer = await requireManager();
  const { rules } = app();
  const [lifts, sites, upcoming] = await Promise.all([
    rules.queries.listLifts(),
    rules.queries.listSites(),
    rules.queries.upcomingReservationCounts(new Date()),
  ]);
  return <LiftsTable lifts={lifts} sites={sites} upcoming={upcoming} canCorrectSerial={can(viewer.operator, "lifts.correct_serial")} />;
}
