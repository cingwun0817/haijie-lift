import { requireAdmin } from "@/auth/session";
import { app } from "@/server/app";
import { USER_STATUS_ORDER } from "../../user-status";
import { UsersTable } from "./users-table";

export const dynamic = "force-dynamic";

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  await requireAdmin();
  const { status: raw } = await searchParams;
  const status = USER_STATUS_ORDER.find((s) => s === raw);
  const { rules } = app();
  const [users, counts] = await Promise.all([rules.queries.listUsers({ status }), rules.queries.countUsersByStatus()]);
  return <UsersTable users={users} counts={counts} status={status ?? "all"} />;
}
