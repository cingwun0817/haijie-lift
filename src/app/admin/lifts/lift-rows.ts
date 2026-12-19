// 平台上自走車的顯示和搜尋：同時列出車號和出廠序號，任一個都能搜尋；沒有車號的顯示「待查核」。純函式，不讀資料庫。

import { liftCodeLabel, liftLabel, type Lift, type LiftStatus, type Site } from "@/reservation/types";

/** 列表上的車號；待查核（還沒有車號）時是「待查核」 */
export function liftCodeText(lift: Pick<Lift, "code">): string {
  return liftCodeLabel(lift.code);
}

/** 列表的搜尋：廠區、車號（或「待查核」）、出廠序號、名稱、備註，任一個包含關鍵字就符合（不分大小寫）；關鍵字空白時都符合 */
export function matchesLiftKeyword(lift: Pick<Lift, "code" | "serialNumber" | "name" | "note">, siteName: string, keyword: string): boolean {
  const k = keyword.trim().toLowerCase();
  if (!k) return true;
  return [siteName, liftCodeText(lift), lift.serialNumber, lift.name, lift.note].some((v) => v.toLowerCase().includes(k));
}

/** 下拉選單的選項：「廠區 車號（出廠序號）」，選單的搜尋用車號或出廠序號都找得到 */
export function liftOptionLabel(lift: Pick<Lift, "code" | "serialNumber">, siteName: string): string {
  return `${liftLabel(siteName, lift.code)}（${lift.serialNumber}）`;
}

/** 列表的篩選條件：廠區可以是「全部」；狀態可以選好幾個，沒有選（空陣列）就是「全部」 */
export type LiftFilter = { siteId: number | "all"; statuses: LiftStatus[]; keyword: string };

/** 依廠區、狀態、關鍵字篩出自走車，依廠區的順序排列；表格和手機的卡片清單共用 */
export function filterLifts(lifts: Lift[], sites: Pick<Site, "id" | "name">[], filter: LiftFilter): Lift[] {
  const names = new Map(sites.map((s) => [s.id, s.name]));
  const order = new Map(sites.map((s, i) => [s.id, i]));
  return lifts
    .filter((l) => filter.siteId === "all" || l.siteId === filter.siteId)
    .filter((l) => filter.statuses.length === 0 || filter.statuses.includes(l.status))
    .filter((l) => matchesLiftKeyword(l, names.get(l.siteId) ?? "", filter.keyword))
    .sort((a, b) => (order.get(a.siteId) ?? 0) - (order.get(b.siteId) ?? 0));
}

/** 一台車可以做的操作：編輯、換廠區，再加上可以改成的狀態 */
export type LiftAction = { kind: "edit" } | { kind: "move" } | { kind: "status"; to: LiftStatus };

/** 目前狀態可以改成哪些狀態；已除役是永久的 */
const NEXT_STATUSES: Record<LiftStatus, LiftStatus[]> = {
  available: ["maintenance", "retired"],
  maintenance: ["available", "retired"],
  retired: [],
};

/** 依序列出一台車可以做的操作；桌面版的按鈕和下拉選單、手機版的「⋯」選單都從這裡產生 */
export function liftActions(lift: Pick<Lift, "status">): LiftAction[] {
  return [{ kind: "edit" }, { kind: "move" }, ...NEXT_STATUSES[lift.status].map((to) => ({ kind: "status" as const, to }))];
}

/** 手機卡片「⋯」選單的一項：操作項目，或編輯、換廠區和狀態變更之間的分隔線 */
export type LiftMenuEntry = LiftAction | { kind: "divider" };

/** 手機卡片的「⋯」選單攤平列出：編輯、換廠區、分隔線、可以改成的狀態；沒有狀態項目（已除役）時不放分隔線 */
export function liftMenuEntries(lift: Pick<Lift, "status">): LiftMenuEntry[] {
  const actions = liftActions(lift);
  const basic = actions.filter((a) => a.kind !== "status");
  const statuses = actions.filter((a) => a.kind === "status");
  return statuses.length === 0 ? basic : [...basic, { kind: "divider" }, ...statuses];
}

/** 列表每頁幾台；表格和卡片清單共用 */
export const LIFTS_PAGE_SIZE = 20;

/** 卡片清單某一頁的車；頁碼超過最後一頁時（例如車變少了）顯示最後一頁 */
export function liftsOnPage<T>(items: T[], page: number): T[] {
  const last = Math.max(1, Math.ceil(items.length / LIFTS_PAGE_SIZE));
  const p = Math.min(Math.max(1, page), last);
  return items.slice((p - 1) * LIFTS_PAGE_SIZE, p * LIFTS_PAGE_SIZE);
}
