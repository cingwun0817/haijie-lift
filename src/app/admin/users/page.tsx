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
  const { rules } = app();
  const [users, counts, viewer] = await Promise.all([
    rules.queries.listUsers({ status }),
    rules.queries.countUsersByStatus(),
    rules.queries.operator(ctx),
  ]);
  // 每一列能做什麼，依目前操作者的角色在伺服器端算好；真正的檢查仍在規則模組
  const rows = users.map((user) => ({
    ...user,
    canManage: viewer ? canManageUser(viewer, user) : false,
    canAssignRole: viewer ? canAssignRole(viewer, user) : false,
  }));
  return <UsersTable users={rows} counts={counts} status={status ?? "all"} />;
}
