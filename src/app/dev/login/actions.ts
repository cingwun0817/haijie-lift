"use server";

import { notFound, redirect } from "next/navigation";
import { completeLineLogin } from "@/auth/session";
import { devModeEnabled } from "@/line/dev-mode";

/**
 * 開發模式：模擬 LINE Login，用任何一個 LINE user ID 登入平台。
 * 和真正的 LINE Login 走同一段登入後的流程（completeLineLogin）。正式環境一律 404。
 */
export async function devLineLoginAction(lineUserId: unknown): Promise<void> {
  if (!devModeEnabled()) notFound();
  if (typeof lineUserId !== "string" || !/^U[0-9A-Za-z-]{1,63}$/.test(lineUserId)) {
    throw new Error("LINE user ID 格式不正確");
  }
  redirect(await completeLineLogin(lineUserId));
}
