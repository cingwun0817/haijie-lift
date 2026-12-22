import { requireManager } from "@/auth/session";
import { devModeEnabled } from "@/line/dev-mode";
import { can } from "@/reservation/permissions";
import { app } from "@/server/app";
import { AdminShell } from "./admin-shell";
import { unchargedNav } from "./uncharged-nav";

// 每個請求都重新檢查目前的角色和狀態（各頁面和 Server Action 也各自檢查，版型在換頁時不一定會重新執行）
export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const viewer = await requireManager();
  const { rules } = app();
  const [counts, openRepairs, outstandingFines] = await Promise.all([
    rules.queries.countUsersByStatus(),
    rules.queries.countOpenRepairs(),
    rules.queries.outstandingFineCounts(new Date()),
  ]);
  return (
    <AdminShell
      username={viewer.displayName}
      roleLabel={viewer.roleLabel}
      isDev={process.env.NODE_ENV !== "production"}
      devMode={devModeEnabled()}
      pendingUsers={counts.pending}
      openRepairs={openRepairs}
      uncharged={unchargedNav(outstandingFines)}
      canManageSites={can(viewer.operator, "sites.manage")}
    >
      {children}
    </AdminShell>
  );
}
