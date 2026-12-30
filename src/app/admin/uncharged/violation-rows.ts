// 未充電回報列表上自走車的稱呼。純函式，不讀資料庫。

import { liftSerialLabel, type UnchargedViolationView } from "@/reservation/types";

/**
 * 未充電回報列表的自走車：
 * - lift：回報當時的廠區＋車子現在的出廠序號（主要稱呼）。出廠序號一律用車子現在的。
 * - code：灰字的車號，回報當時記下的。
 */
export function violationLiftLabel(v: Pick<UnchargedViolationView, "siteName" | "serialNumber" | "liftCode">): { lift: string; code: string } {
  return { lift: liftSerialLabel(v.siteName, v.serialNumber), code: v.liftCode };
}
