"use server";

import { redirect } from "next/navigation";
import { endAdminSession } from "@/auth/session";

export async function logoutAction(): Promise<void> {
  await endAdminSession();
  redirect("/login");
}
