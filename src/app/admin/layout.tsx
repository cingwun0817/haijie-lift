import Link from "next/link";
import { requireAdmin } from "@/auth/session";
import { logoutAction } from "./actions";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requireAdmin();
  return (
    <>
      <nav className="top">
        <strong>自走車預約管理</strong>
        <Link href="/admin/lifts">自走車</Link>
        <span className="spacer" />
        <span className="who">{session.username}</span>
        <form action={logoutAction}>
          <button className="link">登出</button>
        </form>
      </nav>
      <main>{children}</main>
    </>
  );
}
