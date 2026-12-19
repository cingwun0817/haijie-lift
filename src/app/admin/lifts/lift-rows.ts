// 平台上自走車的顯示和搜尋：同時列出車號和出廠序號，任一個都能搜尋；沒有車號的顯示「待查核」。純函式，不讀資料庫。

import { liftCodeLabel, liftLabel, type Lift } from "@/reservation/types";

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
