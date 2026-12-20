// 車況表格子的顯示規則。純函式，不讀資料庫。

import { LIFT_DISPLAY_STATUS_LABEL, type LiftDayState } from "@/reservation/types";

/** 不能預約的狀態：維修中、進場檢查中 */
export type BlockedState = Extract<LiftDayState, "maintenance" | "pending_check">;

export function isBlocked(state: LiftDayState): state is BlockedState {
  return state === "maintenance" || state === "pending_check";
}

/** 不能預約的格子要寫的字：連續的同一種狀態只在第一格寫，其餘的格子（和可以點的格子）是 null */
export function blockedCellLabel(states: readonly LiftDayState[], index: number): string | null {
  const state = states[index];
  if (!isBlocked(state) || states[index - 1] === state) return null;
  return LIFT_DISPLAY_STATUS_LABEL[state];
}
