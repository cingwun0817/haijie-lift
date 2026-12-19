import { requireManager } from "@/auth/session";
import { formatTaipeiDateTime } from "@/lib/taipei-time";
import { isRepairStatus } from "@/reservation/types";
import { app } from "@/server/app";
import { repairLiftLabel } from "./repair-rows";
import { RepairsTable, type RepairRow, type StatusFilter } from "./repairs-table";

export const dynamic = "force-dynamic";

/** 報修清單：可以依狀態（預設待處理）和報修當時的廠區篩選；管理者把報修標記為已處理 */
export default async function RepairsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; site?: string }>;
}) {
  await requireManager();
  const { status: rawStatus, site: rawSite } = await searchParams;
  const status: StatusFilter = rawStatus === "all" ? "all" : isRepairStatus(rawStatus) ? rawStatus : "open";
  const { rules } = app();
  const sites = await rules.queries.listSites();
  // 不認得的廠區一律當作「全部」
  const site = sites.find((s) => String(s.id) === rawSite);
  const repairs = await rules.queries.listRepairs({
    status: status === "all" ? undefined : status,
    siteId: site?.id,
  });
  // 只把畫面用得到的欄位傳給瀏覽器
  const siteById = new Map(sites.map((s) => [s.id, s]));
  const rows: RepairRow[] = repairs.map((r) => ({
    id: r.id,
    ...repairLiftLabel(r, r.lift, siteById.get(r.lift.siteId)),
    liftName: r.lift.name,
    reporterName: r.reporterName,
    description: r.description,
    status: r.status,
    reportedAt: formatTaipeiDateTime(r.createdAt),
    resolution: r.resolution,
    resolverName: r.resolverName,
    resolvedAt: r.resolvedAt ? formatTaipeiDateTime(r.resolvedAt) : null,
  }));
  return (
    <RepairsTable
      repairs={rows}
      status={status}
      site={site?.id ?? null}
      sites={sites.map((s) => ({ id: s.id, name: s.name }))}
    />
  );
}
