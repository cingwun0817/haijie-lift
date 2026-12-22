import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { canEnterAdmin } from "@/auth/platform";
import { requireViewer } from "@/auth/session";
import { officialAccountId } from "@/line/oa-message";
import { loadUserPlatform } from "@/platform/user-view";
import { app } from "@/server/app";
import { SITE_COOKIE } from "./available-lifts-input";
import { UserHome } from "./user-home";

export const dynamic = "force-dynamic";

/**
 * 平台首頁：管理者以上進管理頁面；角色為使用者的人看唯讀頁面（可預約的自走車、我的預約、本月未充電違規）。
 * 唯讀頁面只帶出 loadUserPlatform 整理過的欄位，看不到過去的紀錄、操作紀錄、報修清單和人員資料。
 */
export default async function Home({ searchParams }: { searchParams: Promise<{ start?: string; end?: string; site?: string }> }) {
  const viewer = await requireViewer();
  if (canEnterAdmin(viewer)) redirect("/admin");
  const rememberedSite = (await cookies()).get(SITE_COOKIE)?.value;
  const view = await loadUserPlatform(app().rules, viewer, { ...(await searchParams), rememberedSite }, new Date());
  return (
    <UserHome
      name={viewer.displayName}
      roleLabel={viewer.roleLabel}
      view={view}
      accountId={officialAccountId(process.env.LINE_ADD_FRIEND_URL)}
    />
  );
}
