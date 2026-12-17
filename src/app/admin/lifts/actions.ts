"use server";

import { revalidatePath } from "next/cache";
import type { CreateLiftInput, UpdateLiftInput } from "@/reservation/rules";
import type { LiftStatus, RuleError } from "@/reservation/types";
import { app } from "@/server/app";
import { adminContext, asString } from "../admin-context";

export type LiftActionResult = { ok: true } | { ok: false; error: RuleError };

export async function createLiftAction(input: CreateLiftInput): Promise<LiftActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.createLift(ctx, {
    siteId: Number(input?.siteId),
    code: asString(input?.code),
    name: asString(input?.name),
    note: asString(input?.note),
  });
  if (!result.ok) return result;
  revalidatePath("/admin", "layout");
  return { ok: true };
}

export async function updateLiftAction(liftId: number, input: UpdateLiftInput): Promise<LiftActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.updateLift(ctx, Number(liftId), {
    name: asString(input?.name),
    note: asString(input?.note),
  });
  if (!result.ok) return result;
  revalidatePath("/admin", "layout");
  return { ok: true };
}

export async function moveLiftAction(liftId: number, siteId: number): Promise<LiftActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.moveLift(ctx, Number(liftId), Number(siteId));
  if (!result.ok) return result;
  revalidatePath("/admin", "layout");
  return { ok: true };
}

/** 因為狀態變更而被取消的一筆預約：畫面列出來，給管理者改派 */
/** 因為設定狀態而被取消的預約：被取消的日子從 date 到 endDate */
export type CancelledReservationItem = { id: number; date: string; endDate: string; userName: string };

export type SetLiftStatusResult =
  | {
      ok: true;
      cancelled: CancelledReservationItem[];
      /** 推播失敗的通知則數；狀態變更和取消已經成立，不因推播失敗撤回 */
      notifyFailed: number;
    }
  | { ok: false; error: RuleError };

export async function setLiftStatusAction(liftId: number, status: LiftStatus): Promise<SetLiftStatusResult> {
  const ctx = await adminContext();
  const { rules, line } = app();
  const result = await rules.commands.setLiftStatus(ctx, Number(liftId), asString(status) as LiftStatus);
  if (!result.ok) return result;
  const report = await line.deliverNotifications(result.notifications);
  revalidatePath("/admin", "layout");
  return {
    ok: true,
    cancelled: result.value.cancelled.map((c) => ({ id: c.reservation.id, date: c.days.from, endDate: c.days.to, userName: c.reservation.userName })),
    notifyFailed: report.failed,
  };
}
