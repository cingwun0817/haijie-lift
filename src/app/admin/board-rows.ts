// 車況表格子的顯示規則。純函式，不讀資料庫。

import { formatShortRangeLabel } from "@/lib/taipei-time";
import { LIFT_DISPLAY_STATUS_LABEL, type BoardCellState } from "@/reservation/types";

/** 不能預約的狀態：維修中、進場檢查中 */
export type BlockedState = Extract<BoardCellState, "maintenance" | "pending_check">;

export function isBlocked(state: BoardCellState): state is BlockedState {
  return state === "maintenance" || state === "pending_check";
}

/** 不能預約的格子要寫的字：連續的同一種狀態只在第一格寫，其餘的格子（和可以點的格子）是 null */
export function blockedCellLabel(states: readonly BoardCellState[], index: number): string | null {
  const state = states[index];
  if (!isBlocked(state) || states[index - 1] === state) return null;
  return LIFT_DISPLAY_STATUS_LABEL[state];
}

/** 車況表的標題：這一段的日期範圍；不是今年的日期加上年份。today 是台灣時間的今天 */
export function boardTitle(dates: readonly string[], today: string): string {
  return formatShortRangeLabel({ from: dates[0], to: dates[dates.length - 1] }, today);
}
