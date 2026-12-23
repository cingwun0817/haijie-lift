"use server";

import { revalidatePath } from "next/cache";
import type { CreateLiftInput, SerialNumberConfirmation, UpdateLiftInput } from "@/reservation/rules";
import type { LiftStatus, RuleError } from "@/reservation/types";
import { app } from "@/server/app";
import { adminContext, asString } from "../admin-context";
import { cancelledDaysItems, withNotificationResults, type CancelledReservationItem, type NotifiedReservationItem } from "../reservations/reservation-rows";

export type LiftActionResult = { ok: true } | { ok: false; error: RuleError };

export async function createLiftAction(input: CreateLiftInput): Promise<LiftActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.createLift(ctx, {
    siteId: Number(input?.siteId),
    serialNumber: asString(input?.serialNumber),
    code: asString(input?.code),
    name: asString(input?.name),
    note: asString(input?.note),
    duplicateSerialConfirmed: input?.duplicateSerialConfirmed === true,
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
    // 沒有給車號（undefined）時車號不變
    ...(input?.code === undefined ? {} : { code: asString(input.code) }),
  });
  if (!result.ok) return result;
  revalidatePath("/admin", "layout");
  return { ok: true };
}

/** 最高管理者修正出廠序號 */
export async function correctLiftSerialNumberAction(
  liftId: number,
  serialNumber: string,
  confirmation: SerialNumberConfirmation,
): Promise<LiftActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.correctLiftSerialNumber(ctx, Number(liftId), asString(serialNumber), {
    duplicateSerialConfirmed: confirmation?.duplicateSerialConfirmed === true,
  });
  if (!result.ok) return result;
  revalidatePath("/admin", "layout");
  return { ok: true };
}

/**
 * 換廠區的結果：
 * - needs_confirmation：這台車今天起還有預約，什麼都沒改；affected 是確認後會被取消的預約，給畫面提示。
 * - moved：已經換廠區；cancelled 是因此被取消的預約（給管理者改派），每筆標出 LINE 通知的結果。
 */
export type MoveLiftActionResult =
  | { ok: true; status: "needs_confirmation"; affected: CancelledReservationItem[] }
  | { ok: true; status: "moved"; cancelled: NotifiedReservationItem[] }
  | { ok: false; error: RuleError };

export async function moveLiftAction(
  liftId: number,
  input: { siteId: number; code?: string; confirmed?: boolean },
): Promise<MoveLiftActionResult> {
  const ctx = await adminContext();
  const { rules, line } = app();
  const result = await rules.commands.moveLift(ctx, Number(liftId), {
    siteId: Number(input?.siteId),
    code: asString(input?.code),
    confirmed: input?.confirmed === true,
  });
  if (!result.ok) return result;
  const sites = await rules.queries.listSites();
  if (result.value.status === "needs_confirmation") {
    return { ok: true, status: "needs_confirmation", affected: cancelledDaysItems(result.value.affected, { sites }) };
  }
  const report = await line.deliverNotifications(result.notifications);
  revalidatePath("/admin", "layout");
  return { ok: true, status: "moved", cancelled: withNotificationResults(cancelledDaysItems(result.value.cancelled, { sites }), report.results) };
}

export type SetLiftStatusResult =
  | {
      ok: true;
      /** 因此被取消的預約（給管理者改派），每筆標出 LINE 通知的結果；狀態變更和取消已經成立，不因發送失敗撤回 */
      cancelled: NotifiedReservationItem[];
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
    cancelled: withNotificationResults(cancelledDaysItems(result.value.cancelled, { sites: await rules.queries.listSites() }), report.results),
  };
}
