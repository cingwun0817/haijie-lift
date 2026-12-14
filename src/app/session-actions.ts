"use server";

import { redirect } from "next/navigation";
import { endSession } from "@/auth/session";

/** 登出：系統管理員和用 LINE 登入的人共用 */
export async function logoutAction(): Promise<void> {
  await endSession();
  redirect("/login");
}
