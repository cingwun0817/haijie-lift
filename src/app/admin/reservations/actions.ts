"use server";

import { revalidatePath } from "next/cache";
import { addDaysToDate, isDateString, taipeiDate } from "@/lib/taipei-time";
import { RESERVATION_MAX_DAYS, type DateRange, type RuleError } from "@/reservation/types";
import { app } from "@/server/app";
import { adminContext, asString } from "../admin-context";
import { notificationOutcome, segmentsOf, type ReservationRow } from "./reservation-rows";

export type ReservationActionResult =
  | {
      ok: true;
      /** 這次 LINE 通知的結果；沒有發送（日期都已經過去、或替自己補登）時是 null。預約的變更已經成立，不因發送失敗撤回 */
      notification: "sent" | "failed" | null;
      /** 取消或改派之後，這段預約拆成的各段（還有有效日子的，依日期排序） */
      segments: ReservationRow[];
    }
  | { ok: false; error: RuleError };

/** 補登的結果：預約已經成立，只是讀不到補好的那段時 segments 是 null，和沒有有效的日子（空陣列）分開 */
export type ReserveActionResult =
  | (Omit<Extract<ReservationActionResult, { ok: true }>, "segments"> & { segments: ReservationRow[] | null })
  | Extract<ReservationActionResult, { ok: false }>;

/** 補登、改派時可以選的自走車：那段日期整段可以預約的車 */
/** 可以改派過去的車；進場檢查中的車不會出現，所以都有車號，code 型別仍跟著自走車可為 null */
export type AvailableLiftOption = { id: number; code: string | null; serialNumber: string; name: string; siteId: number; siteName: string };

/** 管理者指定的日子；沒有給或格式不對時是整段（交給規則模組檢查） */
function daysParam(input: unknown): DateRange | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const { from, to } = input as Record<string, unknown>;
  return { from: asString(from), to: asString(to) };
}

/**
 * 取消、改派或補登之後的各段：這次處理到的預約（ids）裡還有有效日子的。
 * 一段預約最多 RESERVATION_MAX_DAYS 天，拆出來的各段都在 around 前後這麼多天以內
 */
async function segmentsAfter(userId: number, around: DateRange, ids: number[]): Promise<ReservationRow[]> {
  const margin = RESERVATION_MAX_DAYS - 1;
  const { rows } = await app().rules.queries.reservationList({
    userId,
    from: addDaysToDate(around.from, -margin),
    to: addDaysToDate(around.to, margin),
  });
  return segmentsOf(rows, ids, taipeiDate(new Date()));
}

/**
 * 管理者補登：替已啟用的使用者預約一段日期（開始日不限制，包括過去；每段最多 14 天），可以填備註；endDate 沒有給時只預約一天。
 * 日期包含今天或之後的日子、而且不是替自己補登時，發送 LINE 通知給預約人，回傳發送的結果
 */
export async function adminReserveAction(input: {
  userId: number;
  liftId: number;
  date: string;
  endDate?: string;
  note?: string;
}): Promise<ReserveActionResult> {
  const ctx = await adminContext();
  const { rules, line } = app();
  const result = await rules.commands.adminReserve(ctx, {
    userId: Number(input?.userId),
    liftId: Number(input?.liftId),
    startDate: asString(input?.date),
    endDate: asString(input?.endDate ?? input?.date),
    note: asString(input?.note),
  });
  if (!result.ok) return result;
  const report = await line.deliverNotifications(result.notifications);
  revalidatePath("/admin", "layout");
  const reserved = result.value;
  // 預約已經成立：讀補好的那段失敗時不當成補登失敗，回傳 null
  const segments = await segmentsAfter(reserved.userId, { from: reserved.startDate, to: reserved.endDate }, [reserved.id]).catch((err) => {
    console.error("[admin] 補登成立，但讀不到補好的那段", reserved.id, err);
    return null;
  });
  return { ok: true, notification: notificationOutcome(report.results), segments };
}

/** 管理者取消預約的整段或其中連續的幾天（days）：發送 LINE 通知給預約人（自己的預約也發送），回傳發送的結果 */
export async function adminCancelReservationAction(reservationId: number, days?: DateRange): Promise<ReservationActionResult> {
  const ctx = await adminContext();
  const { rules, line } = app();
  const result = await rules.commands.adminCancelReservation(ctx, Number(reservationId), daysParam(days));
  if (!result.ok) return result;
  const report = await line.deliverNotifications(result.notifications);
  revalidatePath("/admin", "layout");
  const { reservation, split } = result.value;
  const segments = await segmentsAfter(reservation.userId, { from: reservation.startDate, to: reservation.endDate }, [reservation.id, ...(split ? [split.id] : [])]);
  return { ok: true, notification: notificationOutcome(report.results), segments };
}

/**
 * 管理者把預約的整段或其中連續的幾天（days）改派到那幾天空著的另一台車（可以是別的廠區）：
 * 發送 LINE 通知給預約人（自己的預約也發送），寫出原本和新的廠區、車號，回傳發送的結果
 */
export async function reassignReservationAction(reservationId: number, liftId: number, days?: DateRange): Promise<ReservationActionResult> {
  const ctx = await adminContext();
  const { rules, line } = app();
  const result = await rules.commands.reassignReservation(ctx, Number(reservationId), Number(liftId), daysParam(days));
  if (!result.ok) return result;
  const report = await line.deliverNotifications(result.notifications);
  revalidatePath("/admin", "layout");
  const { reassigned, split } = result.value;
  const ids = [Number(reservationId), reassigned.id, ...(split ? [split.id] : [])];
  const segments = await segmentsAfter(reassigned.userId, { from: reassigned.startDate, to: reassigned.endDate }, ids);
  return { ok: true, notification: notificationOutcome(report.results), segments };
}

/** 某段日期（任何日期，endDate 沒有給時是一天）整段都可以預約的自走車，依廠區、同廠區內依出廠序號自然排序；給補登和改派的選單用 */
export async function availableLiftsAction(date: string, endDate?: string): Promise<AvailableLiftOption[]> {
  await adminContext();
  const from = asString(date);
  const to = asString(endDate ?? date);
  if (!isDateString(from) || !isDateString(to)) return [];
  const lifts = await app().rules.queries.availableLiftsForRange({ from, to });
  return lifts.map(({ lift, site }) => ({ id: lift.id, code: lift.code, serialNumber: lift.serialNumber, name: lift.name, siteId: site.id, siteName: site.name }));
}
