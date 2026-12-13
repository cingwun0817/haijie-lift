import { requireAdmin } from "@/auth/session";
import { AdminShell } from "./admin-shell";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requireAdmin();
  return (
    <AdminShell username={session.username} isDev={process.env.NODE_ENV !== "production"}>
      {children}
    </AdminShell>
  );
}
