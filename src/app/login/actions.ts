"use server";

import { redirect } from "next/navigation";
import { verifyAdminLogin } from "@/auth/admin";
import { startAdminSession } from "@/auth/session";
import { app } from "@/server/app";

export type LoginInput = { username: string; password: string };

/** 登入成功時導向後台；失敗時回傳原因。 */
export async function loginAction(input: LoginInput): Promise<{ error: string }> {
  const admin = await verifyAdminLogin(app().store, String(input.username ?? ""), String(input.password ?? ""));
  if (!admin) return { error: "帳號或密碼錯誤" };
  await startAdminSession(admin);
  redirect("/admin/lifts");
}
