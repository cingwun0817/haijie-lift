import { requireAdmin } from "@/auth/session";
import { devModeEnabled } from "@/line/dev-mode";
import { app } from "@/server/app";
import { AdminShell } from "./admin-shell";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requireAdmin();
  const counts = await app().rules.queries.countUsersByStatus();
  return (
    <AdminShell
      username={session.username}
      isDev={process.env.NODE_ENV !== "production"}
      devMode={devModeEnabled()}
      pendingUsers={counts.pending}
    >
      {children}
    </AdminShell>
  );
}
