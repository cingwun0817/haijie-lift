"use server";

import { revalidatePath } from "next/cache";
import type { UpdateUserInput } from "@/reservation/rules";
import type { Role, RuleError, Trade } from "@/reservation/types";
import { app } from "@/server/app";
import { adminContext, asString } from "../admin-context";

export type UserActionResult = { ok: true } | { ok: false; error: RuleError };
export type ActivateUserResult = { ok: true; notified: boolean } | { ok: false; error: RuleError };

export async function activateUserAction(userId: number): Promise<ActivateUserResult> {
  const ctx = await adminContext();
  const { rules, line } = app();
  const result = await rules.commands.activateUser(ctx, Number(userId));
  if (!result.ok) return result;
  // 啟用已經成立；推播失敗只回報，不撤回啟用
  const report = await line.deliverNotifications(result.notifications);
  revalidatePath("/admin", "layout");
  return { ok: true, notified: report.failed === 0 };
}

export type DisableUserResult = { ok: true; cancelled: number } | { ok: false; error: RuleError };

/** 停用使用者，連帶取消他今天以後的有效預約；不推播 */
export async function disableUserAction(userId: number): Promise<DisableUserResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.disableUser(ctx, Number(userId));
  if (!result.ok) return result;
  revalidatePath("/admin", "layout");
  return { ok: true, cancelled: result.value.cancelled.length };
}

export async function updateUserAction(userId: number, input: UpdateUserInput): Promise<UserActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.updateUser(ctx, Number(userId), {
    name: asString(input?.name),
    note: asString(input?.note),
    phone: asString(input?.phone),
    // 不認得的工種交給規則模組拒絕；null 表示清除
    trade: input?.trade == null ? null : (String(input.trade) as Trade),
  });
  if (!result.ok) return result;
  revalidatePath("/admin/users");
  return { ok: true };
}

export async function changeUserRoleAction(userId: number, role: Role): Promise<UserActionResult> {
  const ctx = await adminContext();
  // 角色值來自瀏覽器，交給規則模組檢查
  const result = await app().rules.commands.changeUserRole(ctx, Number(userId), asString(role) as Role);
  if (!result.ok) return result;
  revalidatePath("/admin/users");
  return { ok: true };
}
