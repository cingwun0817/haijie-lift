"use server";

import { revalidatePath } from "next/cache";
import type { RuleError } from "@/reservation/types";
import { app } from "@/server/app";
import { adminContext, asString } from "../admin-context";

/** notified：推播給當事人有沒有送出（當事人已停用時不推播，也算 true） */
export type RevokeUnchargedResult = { ok: true; notified: boolean } | { ok: false; error: RuleError };

/** 撤銷一筆未充電違規（原因必填），推播給當事人使用日、車、原因和本月目前的次數 */
export async function revokeUnchargedAction(violationId: number, input: { reason: string }): Promise<RevokeUnchargedResult> {
  const ctx = await adminContext();
  const { rules, line } = app();
  const result = await rules.commands.revokeUncharged(ctx, Number(violationId), { reason: asString(input?.reason) });
  if (!result.ok) return result;
  // 撤銷已經成立；推播失敗只回報，不撤回撤銷
  const report = await line.deliverNotifications(result.notifications);
  revalidatePath("/admin/uncharged");
  return { ok: true, notified: report.failed === 0 };
}
