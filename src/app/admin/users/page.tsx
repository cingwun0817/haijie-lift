import { requireAdmin } from "@/auth/session";
import type { UserStatus } from "@/reservation/types";
import { app } from "@/server/app";
import { UsersTable } from "./users-table";

export const dynamic = "force-dynamic";

const STATUSES: UserStatus[] = ["pending", "active", "disabled"];

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  await requireAdmin();
  const { status: raw } = await searchParams;
  const status = STATUSES.find((s) => s === raw);
  const { rules } = app();
  const [users, counts] = await Promise.all([rules.queries.listUsers({ status }), rules.queries.countUsersByStatus()]);
  return <UsersTable users={users} counts={counts} status={status ?? "all"} />;
}
