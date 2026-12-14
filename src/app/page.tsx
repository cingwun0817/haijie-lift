import { redirect } from "next/navigation";
import { canEnterAdmin } from "@/auth/platform";
import { requireViewer } from "@/auth/session";
import { UserHome } from "./user-home";

export const dynamic = "force-dynamic";

/** 平台首頁：管理者以上進管理頁面；角色為使用者的人看自己的首頁（唯讀頁面見 #21） */
export default async function Home() {
  const viewer = await requireViewer();
  if (canEnterAdmin(viewer)) redirect("/admin");
  return <UserHome name={viewer.displayName} roleLabel={viewer.roleLabel} />;
}
