import { notFound } from "next/navigation";
import { devModeEnabled } from "@/line/dev-mode";
import { app } from "@/server/app";
import { DevLogin } from "./dev-login";

export const dynamic = "force-dynamic";
export const metadata = { title: "模擬 LINE 登入（開發模式）" };

export default async function DevLoginPage() {
  // 開發模式沒有開啟時，這個頁面不存在
  if (!devModeEnabled()) notFound();
  const users = await app().rules.queries.listUsers();
  return (
    <DevLogin
      users={users.map((u) => ({ lineUserId: u.lineUserId, name: u.name, status: u.status, role: u.role }))}
    />
  );
}
