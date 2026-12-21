import { requireManager } from "@/auth/session";
import { taipeiDate } from "@/lib/taipei-time";
import { RESERVATION_LIST_PAGE_SIZE, type ReservationListQuery } from "@/reservation/rules";
import { app } from "@/server/app";
import { liftOptionLabel } from "../lifts/lift-rows";
import { reservationFilterFromParams, reservationRow, type ReservationSearchParams } from "./reservation-rows";
import { ReservationsTable } from "./reservations-table";

export const dynamic = "force-dynamic";

/**
 * 預約管理：一段預約一列，列出日期範圍、有效天數、狀態（含提早結束）、最近一次的 LINE 通知和備註；包含已取消的預約。
 * 預設依建立時間由新到舊排，「日期範圍」和「建立時間」兩欄可以在畫面上切換排序。
 * 依日期範圍（和預約的範圍有重疊就列出）、廠區、自走車、使用者篩選，日期範圍預設不限。
 * 可以補登一段日期（開始日不限制），也可以對有效的預約整段或其中幾天取消、改派。
 */
export default async function ReservationsPage({ searchParams }: { searchParams: Promise<ReservationSearchParams> }) {
  const viewer = await requireManager();
  const params = await searchParams;
  const now = new Date();
  const { rules } = app();
  const [users, lifts, sites] = await Promise.all([rules.queries.listUsers(), rules.queries.listLifts(), rules.queries.listSites()]);
  const filter = reservationFilterFromParams(params, { sites, lifts, users });
  const query: ReservationListQuery = {
    from: filter.from ?? undefined,
    to: filter.to ?? undefined,
    siteId: filter.site ?? undefined,
    liftId: filter.lift ?? undefined,
    userId: filter.user ?? undefined,
  };
  const { rows, truncated } = await rules.queries.reservationList(query);
  const siteName = new Map(sites.map((s) => [s.id, s.name]));
  // 只把畫面用得到的欄位傳給瀏覽器
  const today = taipeiDate(now);
  const data = rows.map((r) => reservationRow(r, today));
  return (
    <ReservationsTable
      rows={data}
      truncated={truncated}
      limit={RESERVATION_LIST_PAGE_SIZE}
      filter={filter}
      today={today}
      viewerUserId={viewer.operator.userId}
      options={{
        users: users.map((u) => ({ value: u.id, label: u.name })),
        lifts: lifts.map((l) => ({ value: l.id, label: liftOptionLabel(l, siteName.get(l.siteId) ?? ""), siteId: l.siteId })),
        sites: sites.map((s) => ({ value: s.id, label: s.name })),
      }}
      // 補登只能選已啟用的使用者和使用中的廠區
      reserveUsers={users.filter((u) => u.status === "active").map((u) => ({ id: u.id, name: u.name }))}
      reserveSites={sites.filter((s) => s.status === "active").map((s) => ({ id: s.id, name: s.name }))}
    />
  );
}
