"use server";

import { revalidatePath } from "next/cache";
import { isDateString } from "@/lib/taipei-time";
import type { RuleError } from "@/reservation/types";
import { app } from "@/server/app";
import { adminContext, asString } from "../admin-context";

export type ReservationActionResult =
  | {
      ok: true;
      /** 推播失敗的通知則數；預約的變更已經成立，不因推播失敗撤回 */
      notifyFailed: number;
    }
  | { ok: false; error: RuleError };

/** 補登、改派時可以選的自走車：那天可以預約的車 */
export type AvailableLiftOption = { id: number; code: string; name: string; siteId: number; siteName: string };

/** 管理者補登：替已啟用的使用者預約任何日期，可以填備註；endDate 沒有給時只預約一天 */
export async function adminReserveAction(input: {
  userId: number;
  liftId: number;
  date: string;
  endDate?: string;
  note?: string;
}): Promise<ReservationActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.adminReserve(ctx, {
    userId: Number(input?.userId),
    liftId: Number(input?.liftId),
    startDate: asString(input?.date),
    endDate: asString(input?.endDate ?? input?.date),
    note: asString(input?.note),
  });
  if (!result.ok) return result;
  revalidatePath("/admin", "layout");
  return { ok: true, notifyFailed: 0 };
}

/** 管理者取消預約：推播給預約的使用者 */
export async function adminCancelReservationAction(reservationId: number): Promise<ReservationActionResult> {
  const ctx = await adminContext();
  const { rules, line } = app();
  const result = await rules.commands.adminCancelReservation(ctx, Number(reservationId));
  if (!result.ok) return result;
  const report = await line.deliverNotifications(result.notifications);
  revalidatePath("/admin", "layout");
  return { ok: true, notifyFailed: report.failed };
}

/** 管理者把預約改派到同一天的另一台空車：推播給預約的使用者，寫出新的車號 */
export async function reassignReservationAction(reservationId: number, liftId: number): Promise<ReservationActionResult> {
  const ctx = await adminContext();
  const { rules, line } = app();
  const result = await rules.commands.reassignReservation(ctx, Number(reservationId), Number(liftId));
  if (!result.ok) return result;
  const report = await line.deliverNotifications(result.notifications);
  revalidatePath("/admin", "layout");
  return { ok: true, notifyFailed: report.failed };
}

/** 某段日期（任何日期，endDate 沒有給時是一天）整段都可以預約的自走車，依廠區、再依編號排序；給補登和改派的選單用 */
export async function availableLiftsAction(date: string, endDate?: string): Promise<AvailableLiftOption[]> {
  await adminContext();
  const from = asString(date);
  const to = asString(endDate ?? date);
  if (!isDateString(from) || !isDateString(to)) return [];
  const lifts = await app().rules.queries.availableLiftsForRange({ from, to });
  return lifts.map(({ lift, site }) => ({ id: lift.id, code: lift.code, name: lift.name, siteId: site.id, siteName: site.name }));
}
