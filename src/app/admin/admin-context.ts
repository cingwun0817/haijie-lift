import "server-only";
import { requireAdmin } from "@/auth/session";
import type { CommandContext } from "@/reservation/types";

/** Server Action 用：確認已登入，並組出以管理者為操作者的指令情境。 */
export async function adminContext(): Promise<CommandContext> {
  const session = await requireAdmin();
  return { actor: { type: "admin", adminId: session.adminId }, channel: "platform", now: new Date() };
}

// Server Action 的參數來自瀏覽器，不能相信型別，一律轉成字串
export const asString = (v: unknown) => (typeof v === "string" ? v : "");
