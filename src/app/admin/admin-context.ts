import "server-only";
import { requireManager } from "@/auth/session";
import type { CommandContext } from "@/reservation/types";

/**
 * Server Action 和 Route Handler（例如下載 CSV）用：重新讀出登入者目前的角色和狀態，確認能進管理頁面，並組出指令情境。
 * 真正的權限檢查（例如管理者只能處理角色為使用者的人）在規則模組裡。
 */
export async function adminContext(): Promise<CommandContext> {
  const viewer = await requireManager();
  return { ...viewer.context, now: new Date() };
}

// Server Action 的參數來自瀏覽器，不能相信型別，一律轉成字串
export const asString = (v: unknown) => (typeof v === "string" ? v : "");
