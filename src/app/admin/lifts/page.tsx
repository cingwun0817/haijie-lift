import { requireAdmin } from "@/auth/session";
import { app } from "@/server/app";
import { LiftsTable } from "./lifts-table";

export const dynamic = "force-dynamic";

export default async function LiftsPage() {
  await requireAdmin();
  const lifts = await app().rules.queries.listLifts();
  return <LiftsTable lifts={lifts} />;
}
