import { requireAdmin } from "@/auth/session";
import { devModeEnabled } from "@/line/dev-mode";
import { ACTOR_ROLE_LABEL } from "@/reservation/types";
import { app } from "@/server/app";
import { AdminShell } from "./admin-shell";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requireAdmin();
  const counts = await app().rules.queries.countUsersByStatus();
  return (
    <AdminShell
      username={session.username}
      roleLabel={ACTOR_ROLE_LABEL.system_admin}
      isDev={process.env.NODE_ENV !== "production"}
      devMode={devModeEnabled()}
      pendingUsers={counts.pending}
    >
      {children}
    </AdminShell>
  );
}
