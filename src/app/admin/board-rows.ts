// 車況表格子的顯示規則。純函式，不讀資料庫。

import { formatShortRangeLabel } from "@/lib/taipei-time";
import { LIFT_DISPLAY_STATUS_LABEL, liftSerialLabel, type BoardCellState, type Site } from "@/reservation/types";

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

/** 現在廠區那一列上，當天的預約記在別的廠區時要寫的字，例如「在 A 廠已預約」；廠區名稱是英數字開頭或結尾時和中文字之間空一格 */
export function reservedElsewhereLabel(siteName: string): string {
  const before = /^[\x21-\x7e]/.test(siteName) ? " " : "";
  const after = /[\x21-\x7e]$/.test(siteName) ? " " : "";
  return `在${before}${siteName}${after}已預約`;
}

/**
 * 「今天已預約 N / M 台」：只算列在現在廠區的列（current），舊廠區和已除役的列不算。
 * todayIndex 是今天在這一段的第幾格；這一段不含今天（-1）時是 null。
 */
export function reservedTodayCount(
  rows: readonly { current: boolean; cells: readonly { state: BoardCellState }[] }[],
  todayIndex: number,
): { reserved: number; total: number } | null {
  if (todayIndex < 0) return null;
  const current = rows.filter((r) => r.current);
  return { reserved: current.filter((r) => r.cells[todayIndex]?.state === "reserved").length, total: current.length };
}

/** 表格的一列：廠區的分組標題，或一台自走車。count 是現在在這個廠區的車數，不含以前在這裡的車和已除役的車 */
export type BoardTableRow<R> = { kind: "site"; key: string; siteName: string; count: number } | ({ kind: "lift"; key: string } & R);

/** rows 已經依廠區排序；在每個廠區前面插入分組標題 */
export function withSiteHeaders<R extends { lift: { id: number; siteId: number; siteName: string }; current: boolean }>(
  rows: readonly R[],
): BoardTableRow<R>[] {
  const result: BoardTableRow<R>[] = [];
  let header: Extract<BoardTableRow<R>, { kind: "site" }> | null = null;
  for (const row of rows) {
    const { id, siteId, siteName } = row.lift;
    if (!header || header.key !== `site-${siteId}`) {
      header = { kind: "site", key: `site-${siteId}`, siteName, count: 0 };
      result.push(header);
    }
    if (row.current) header.count++;
    result.push({ kind: "lift", key: `lift-${siteId}-${id}`, ...row });
  }
  return result;
}

/** 廠區篩選的選項：只有使用中的廠區。已停用的廠區只在「全部廠區」看得到（換過廠區的車，過去的預約列在那裡） */
export function siteFilterOptions(sites: readonly Site[]): { id: number; name: string }[] {
  return sites.filter((s) => s.status === "active").map((s) => ({ id: s.id, name: s.name }));
}

/** 車況表的標題：這一段的日期範圍；不是今年的日期加上年份。today 是台灣時間的今天 */
export function boardTitle(dates: readonly string[], today: string): string {
  return formatShortRangeLabel({ from: dates[0], to: dates[dates.length - 1] }, today);
}

/** 點格子開的對話框標題，例如「補登：12/22（二） 北部廠區 19827」；出廠序號是車子現在的。today 是台灣時間的今天，不是今年的日期加上年份 */
export function cellDialogTitle(
  kind: "reserve" | "manage",
  date: string,
  lift: { siteName: string; serialNumber: string },
  today: string,
): string {
  return `${kind === "reserve" ? "補登" : "預約"}：${formatShortRangeLabel({ from: date, to: date }, today)} ${liftSerialLabel(lift.siteName, lift.serialNumber)}`;
}
