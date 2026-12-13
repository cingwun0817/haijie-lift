"use server";

import { redirect } from "next/navigation";
import { verifyAdminLogin } from "@/auth/admin";
import { startAdminSession } from "@/auth/session";
import { app } from "@/server/app";

export type LoginState = { error: string | null };

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const username = String(formData.get("username") ?? "");
  const password = String(formData.get("password") ?? "");
  const admin = await verifyAdminLogin(app().store, username, password);
  if (!admin) return { error: "帳號或密碼錯誤" };
  await startAdminSession(admin);
  redirect("/admin/lifts");
}
