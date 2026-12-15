import { notFound } from "next/navigation";
import { requireManager } from "@/auth/session";
import { formatTaipeiDateTime } from "@/lib/taipei-time";
import { liftLabel } from "@/reservation/types";
import { app } from "@/server/app";
import { LiftDetail, type TimelineRow } from "./lift-detail";

export const dynamic = "force-dynamic";

/**
 * 自走車詳細頁：上方是基本資料和目前狀態，下方是這台車的操作紀錄時間軸（由新到舊）。
 * 預設近 3 個月；「看更早」把 since 往前帶，再往前載入。權限同操作紀錄頁。
 */
export default async function LiftDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ since?: string }>;
}) {
  await requireManager();
  const [{ id }, { since }] = await Promise.all([params, searchParams]);
  if (!/^\d+$/.test(id)) notFound();
  const { rules } = app();
  const lift = await rules.queries.findLift(Number(id));
  if (!lift) notFound();
  const now = new Date();
  const [site, openRepairs, upcoming, timeline] = await Promise.all([
    rules.queries.findSite(lift.siteId),
    rules.queries.openRepairCounts(),
    rules.queries.upcomingReservationCounts(now),
    rules.queries.liftTimeline(lift.id, { now, since: typeof since === "string" ? since : undefined }),
  ]);
  // 只把畫面用得到的欄位傳給瀏覽器
  const rows: TimelineRow[] = timeline.rows.map((r) => ({
    id: r.entry.id,
    occurredAt: formatTaipeiDateTime(r.entry.occurredAt),
    action: r.entry.action,
    actionLabel: r.actionLabel,
    actorName: r.actorName,
    isSystemAdmin: r.entry.actor.type === "admin",
    actorRoleLabel: r.actorRoleLabel,
    channelLabel: r.channelLabel,
    targetLabel: r.targetLabel,
    detail: r.detail,
  }));
  return (
    <LiftDetail
      lift={lift}
      label={liftLabel(site?.name ?? "", lift.code)}
      siteName={site?.name ?? ""}
      openRepairs={openRepairs[lift.id] ?? 0}
      upcoming={upcoming[lift.id] ?? 0}
      rows={rows}
      since={timeline.since}
      earlier={timeline.earlier}
    />
  );
}
