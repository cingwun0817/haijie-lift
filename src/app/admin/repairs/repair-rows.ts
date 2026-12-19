// 報修列表上自走車的稱呼。純函式，不讀資料庫。

import { liftLabel, type Lift, type Site } from "@/reservation/types";

/**
 * 報修列表的自走車：
 * - label：這台車現在的廠區＋車號（沒有車號時是「進場檢查中」）。報修沒有記下當時的車號，
 *   所以不能用報修當時的廠區配上現在的車號，否則換過廠區的車會組出不存在的稱呼。
 * - reportedAtSite：車子換過廠區時，報修當時的廠區（例如「報修時在北廠」）；沒換過時是 null。
 * - serialNumber：出廠序號，換廠區、換車號都不變，用來核對是哪台實體車。
 */
export function repairLiftLabel(
  repair: { siteId: number; site: Pick<Site, "name"> },
  lift: Pick<Lift, "siteId" | "code" | "serialNumber">,
  currentSite: Pick<Site, "name"> | undefined,
): { label: string; reportedAtSite: string | null; serialNumber: string } {
  const moved = lift.siteId !== repair.siteId;
  return {
    label: liftLabel(moved ? (currentSite?.name ?? "") : repair.site.name, lift.code),
    reportedAtSite: moved ? repair.site.name : null,
    serialNumber: lift.serialNumber,
  };
}
