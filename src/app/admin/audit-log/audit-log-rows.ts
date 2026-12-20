// 操作紀錄頁的畫面資料：列表的一列、篩選條件，和手機上收進「篩選」按鈕的篩選（#144）。純函式，不讀資料庫。

import type { ActorRole, AuditAction, Channel } from "@/reservation/types";

/** 列表的一列：只放畫面用得到的欄位，時間已經轉成台灣時間的文字 */
export type AuditRow = {
  id: number;
  occurredAt: string;
  actorName: string;
  isSystemAdmin: boolean;
  actorRole: ActorRole;
  actorRoleLabel: string;
  channel: Channel;
  channelLabel: string;
  actionLabel: string;
  targetLabel: string;
  detail: string;
};

/** 目前的篩選條件；null 是不篩選。日期是台灣時間的 YYYY-MM-DD */
export type AuditFilterValues = {
  from: string | null;
  to: string | null;
  user: number | null;
  lift: number | null;
  site: number | null;
  action: AuditAction | null;
  role: ActorRole | null;
  channel: Channel | null;
};

/** 手機上收進「篩選」按鈕的條件；日期範圍直接顯示在畫面上，不在這裡 */
const COLLAPSED_KEYS = ["user", "lift", "site", "action", "role", "channel"] as const satisfies readonly (keyof AuditFilterValues)[];

/** 手機「篩選」按鈕的文字：有套用收進按鈕的條件時寫出幾個，例如「篩選（2）」 */
export function filterToggleLabel(filter: AuditFilterValues): string {
  const count = COLLAPSED_KEYS.filter((key) => filter[key] !== null).length;
  return count > 0 ? `篩選（${count}）` : "篩選";
}
