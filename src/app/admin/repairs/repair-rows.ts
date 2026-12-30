// 報修列表上自走車的稱呼。純函式，不讀資料庫。

import { liftCodeLabel, liftSerialLabel, type Lift, type Site } from "@/reservation/types";

/**
 * 報修列表的自走車：
 * - label：這台車現在的廠區＋出廠序號（主要稱呼）。出廠序號一律用車子現在的；報修沒有記下當時的車號，
 *   灰字只能放車子現在的車號，所以稱呼的廠區也用車子現在的，兩者才對得上。
 * - reportedAtSite：車子換過廠區時，報修當時的廠區（例如「報修時在北廠」）；沒換過時是 null。
 * - code：灰字的車號，車子現在的；沒有車號時是「進場檢查中」。
 */
export function repairLiftLabel(
  repair: { siteId: number; site: Pick<Site, "name"> },
  lift: Pick<Lift, "siteId" | "code" | "serialNumber">,
  currentSite: Pick<Site, "name"> | undefined,
): { label: string; reportedAtSite: string | null; code: string } {
  const moved = lift.siteId !== repair.siteId;
  return {
    label: liftSerialLabel(moved ? (currentSite?.name ?? "") : repair.site.name, lift.serialNumber),
    reportedAtSite: moved ? repair.site.name : null,
    code: liftCodeLabel(lift.code),
  };
}
