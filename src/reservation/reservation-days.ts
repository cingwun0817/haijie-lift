// 預約和預約日之間共用的計算：兩種儲存實作都用這裡從每一天的列算出預約的有效範圍、天數和狀態。

import { addDaysToDate } from "@/lib/taipei-time";
import { RESERVATION_MAX_DAYS, type Actor, type DateRange, type Reservation, type ReservationDay } from "./types";

/** 預約主表上存的欄位；其餘欄位（狀態、有效範圍、天數、取消資訊）從每一天的列算出來 */
export type ReservationHeader = Omit<Reservation, "status" | "activeRange" | "activeDays" | "endedEarly" | "cancelledAt" | "cancelledBy">;

/** 開始日選好後，結束日可以選的範圍：開始日到開始日 + RESERVATION_MAX_DAYS - 1 天（含頭尾） */
export function endDateWindow(startDate: string): DateRange {
  return { from: startDate, to: addDaysToDate(startDate, RESERVATION_MAX_DAYS - 1) };
}

/** from 到 to（含）的每一天 */
export function datesOf(range: DateRange): string[] {
  const dates: string[] = [];
  for (let d = range.from; d <= range.to; d = addDaysToDate(d, 1)) dates.push(d);
  return dates;
}

/** 兩段日期重疊的部分（含頭尾）；沒有重疊時是 null */
export function overlapOf(a: DateRange, b: DateRange): DateRange | null {
  const from = a.from > b.from ? a.from : b.from;
  const to = a.to < b.to ? a.to : b.to;
  return from <= to ? { from, to } : null;
}

/** 範圍的天數（含頭尾）；to 早於 from 時是 0 */
export function dayCount(range: DateRange): number {
  return datesOf(range).length;
}

/**
 * 從主表的欄位和這筆預約的每一天算出完整的預約：
 * 有效的日子決定有效範圍和天數；有日子因提早結束而取消時是提早結束過；每一天都取消時，狀態是已取消，取消資訊是最後一次取消。
 */
export function summarizeReservation(header: ReservationHeader, days: readonly ReservationDay[]): Reservation {
  const active = days.filter((d) => d.status === "active").map((d) => d.date).sort();
  let cancelledAt: Date | null = null;
  let cancelledBy: Actor | null = null;
  if (active.length === 0) {
    for (const d of days) {
      if (d.cancelledAt && (!cancelledAt || d.cancelledAt.getTime() > cancelledAt.getTime())) {
        cancelledAt = d.cancelledAt;
        cancelledBy = d.cancelledBy;
      }
    }
  }
  return {
    ...header,
    status: active.length > 0 ? "active" : "cancelled",
    activeRange: active.length > 0 ? { from: active[0], to: active[active.length - 1] } : null,
    activeDays: active.length,
    endedEarly: days.some((d) => d.cancelReason === "ended_early"),
    cancelledAt,
    cancelledBy,
  };
}
