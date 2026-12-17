import { requireManager } from "@/auth/session";
import { isDateString, taipeiDate } from "@/lib/taipei-time";
import { RESERVATION_LIST_PAGE_SIZE, reservationWindow, type ReservationListQuery } from "@/reservation/rules";
import { liftLabel } from "@/reservation/types";
import { app } from "@/server/app";
import { ReservationsTable, type ReservationFilterValues, type ReservationRow } from "./reservations-table";

export const dynamic = "force-dynamic";

type Params = { from?: string; to?: string; site?: string; lift?: string; user?: string };

/** 網址上的日期：沒有這個參數時用預設值；空字串表示不限；格式不對時當作不限 */
function dateParam(raw: string | undefined, fallback: string): string | null {
  if (raw === undefined) return fallback;
  return isDateString(raw) ? raw : null;
}

/**
 * 預約管理：依日期範圍、廠區、自走車、使用者篩選，包含已取消的預約，並顯示備註。
 * 日期範圍預設是今天到 14 天後。可以補登任何日期，也可以取消或改派有效的預約。
 */
export default async function ReservationsPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireManager();
  const params = await searchParams;
  const now = new Date();
  const window = reservationWindow(now);
  const { rules } = app();
  const [users, lifts, sites] = await Promise.all([rules.queries.listUsers(), rules.queries.listLifts(), rules.queries.listSites()]);
  // 不認得的條件一律當作「全部」
  const user = users.find((u) => String(u.id) === params.user);
  const lift = lifts.find((l) => String(l.id) === params.lift);
  const site = sites.find((s) => String(s.id) === params.site);
  const filter: ReservationFilterValues = {
    from: dateParam(params.from, window.from),
    to: dateParam(params.to, window.to),
    site: site?.id ?? null,
    lift: lift?.id ?? null,
    user: user?.id ?? null,
  };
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
  const data: ReservationRow[] = rows.map((r) => ({
    id: r.reservation.id,
    date: r.reservation.startDate,
    endDate: r.reservation.endDate,
    liftId: r.lift.id,
    liftLabel: liftLabel(r.site.name, r.lift.code),
    liftName: r.lift.name,
    siteId: r.site.id,
    userName: r.userName,
    note: r.reservation.note,
    status: r.reservation.status,
    createdByName: r.createdByName,
    cancelledByName: r.cancelledByName,
  }));
  return (
    <ReservationsTable
      rows={data}
      truncated={truncated}
      limit={RESERVATION_LIST_PAGE_SIZE}
      filter={filter}
      defaultRange={window}
      today={taipeiDate(now)}
      options={{
        users: users.map((u) => ({ value: u.id, label: u.name })),
        lifts: lifts.map((l) => ({ value: l.id, label: liftLabel(siteName.get(l.siteId) ?? "", l.code), siteId: l.siteId })),
        sites: sites.map((s) => ({ value: s.id, label: s.name })),
      }}
      // 補登只能選已啟用的使用者和使用中的廠區
      reserveUsers={users.filter((u) => u.status === "active").map((u) => ({ id: u.id, name: u.name }))}
      reserveSites={sites.filter((s) => s.status === "active").map((s) => ({ id: s.id, name: s.name }))}
    />
  );
}
