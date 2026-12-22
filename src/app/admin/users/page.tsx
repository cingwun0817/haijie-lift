import { taipeiDate } from "@/lib/taipei-time";
import { canAssignRole, canManageUser } from "@/reservation/permissions";
import { app } from "@/server/app";
import { adminContext } from "../admin-context";
import { USER_STATUS_ORDER } from "../../user-status";
import { UsersTable } from "./users-table";

export const dynamic = "force-dynamic";

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const ctx = await adminContext();
  const { status: raw } = await searchParams;
  const status = USER_STATUS_ORDER.find((s) => s === raw);
  const now = new Date();
  const { rules } = app();
  const [users, counts, viewer, days] = await Promise.all([
    rules.queries.listUsers({ status }),
    rules.queries.countUsersByStatus(),
    rules.queries.operator(ctx),
    rules.queries.reservationDayCounts(now),
  ]);
  // 每一列能做什麼，依目前操作者的角色在伺服器端算好；真正的檢查仍在規則模組
  const rows = users.map((user) => ({
    ...user,
    canManage: viewer ? canManageUser(viewer, user) : false,
    canAssignRole: viewer ? canAssignRole(viewer, user) : false,
    // 不能停用自己（規則模組也會擋）
    isSelf: viewer?.userId === user.id,
    reservationDays: days[user.id] ?? { thisMonth: 0, total: 0 },
  }));
  return <UsersTable users={rows} counts={counts} status={status ?? "all"} today={taipeiDate(now)} />;
}
