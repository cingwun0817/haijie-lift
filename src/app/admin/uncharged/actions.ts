"use server";

import { revalidatePath } from "next/cache";
import type { RuleError } from "@/reservation/types";
import { app } from "@/server/app";
import { adminContext, asString } from "../admin-context";
import { revokeDelivery, type RevokeDelivery } from "./revoke-text";

/** delivery：推播給當事人的結果（當事人已停用時不推播，是 skipped） */
export type RevokeUnchargedResult = { ok: true; delivery: RevokeDelivery } | { ok: false; error: RuleError };

/** 撤銷一筆未充電違規（原因必填），推播給當事人使用日、車、原因和本月目前的次數 */
export async function revokeUnchargedAction(violationId: number, input: { reason: string }): Promise<RevokeUnchargedResult> {
  const ctx = await adminContext();
  const { rules, line } = app();
  const result = await rules.commands.revokeUncharged(ctx, Number(violationId), { reason: asString(input?.reason) });
  if (!result.ok) return result;
  // 撤銷已經成立；推播失敗只回報，不撤回撤銷
  const report = await line.deliverNotifications(result.notifications);
  // 導覽列的達 3 次未收訖人數也會變
  revalidatePath("/admin", "layout");
  return { ok: true, delivery: revokeDelivery(report) };
}

/** 標記某人某月（YYYY-MM）的罰款收訖（備註選填），不推播 */
export type MarkFineResult = { ok: true } | { ok: false; error: RuleError };

export async function markFineReceivedAction(userId: number, month: string, input: { note: string }): Promise<MarkFineResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.markFineReceived(ctx, { userId: Number(userId), month: asString(month), note: asString(input?.note) });
  if (!result.ok) return result;
  // 導覽列的達 3 次未收訖人數也會變
  revalidatePath("/admin", "layout");
  return { ok: true };
}

export type CancelFineResult = { ok: true } | { ok: false; error: RuleError };

/** 取消按錯的罰款收訖標記（原因必填）；不推播 */
export async function cancelFineReceivedAction(fineId: number, input: { reason: string }): Promise<CancelFineResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.cancelFineReceived(ctx, Number(fineId), { reason: asString(input?.reason) });
  if (!result.ok) return result;
  // 導覽列的達 3 次未收訖人數也會變
  revalidatePath("/admin", "layout");
  return { ok: true };
}
