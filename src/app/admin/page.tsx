import { requireManager } from "@/auth/session";
import { isDateString, taipeiDate } from "@/lib/taipei-time";
import { TRADE_LABEL } from "@/reservation/types";
import { app } from "@/server/app";
import { siteFilterOptions } from "./board-rows";
import { BoardView, type BoardData } from "./board-view";
import { lineNotificationLabel, reassignmentLabel } from "./reservations/reservation-rows";

export const dynamic = "force-dynamic";

/**
 * 後台首頁：車況表（自走車 × 14 天，預設從今天起，可以往前翻或選開始日，依廠區分組）
 * 與某一天可預約的自走車；可以篩選廠區。點空格子可以補登一段日期，點有預約的格子可以整段或其中幾天取消、改派。
 */
export default async function BoardPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; site?: string; boardFrom?: string }>;
}) {
  const viewer = await requireManager();
  const now = new Date();
  const today = taipeiDate(now);
  const { date: rawDate, site: rawSite, boardFrom } = await searchParams;
  const date = rawDate && isDateString(rawDate) ? rawDate : today;
  const { rules } = app();
  const sites = siteFilterOptions(await rules.queries.listSites());
  // 不認得的、已停用的廠區一律當作「全部」
  const site = sites.find((s) => String(s.id) === rawSite);
  const filter = { siteId: site?.id };
  const [board, available, openRepairs, activeUsers] = await Promise.all([
    // 無效或太晚的開始日由規則模組處理
    rules.queries.board(now, { ...filter, startDate: boardFrom }),
    rules.queries.dayStatus(date, filter).then((days) => days.filter((d) => d.state === "available")),
    rules.queries.openRepairCounts(),
    rules.queries.listUsers({ status: "active" }),
  ]);
  // 只把畫面用得到的欄位傳給瀏覽器
  const data: BoardData = {
    dates: board.dates,
    lastStart: board.lastStart,
    hasNext: board.hasNext,
    rows: board.rows.map(({ lift, site, code, current, cells }) => ({
      lift: { id: lift.id, code, serialNumber: lift.serialNumber, name: lift.name, siteId: site.id, siteName: site.name },
      current,
      retired: lift.status === "retired",
      // 報修是車子現在的狀況，只標示在現在廠區的那一列
      openRepairs: current ? (openRepairs[lift.id] ?? 0) : 0,
      cells: cells.map((c) => ({
        date: c.date,
        state: c.state,
        canReserve: c.canReserve,
        canManage: c.canManage,
        elsewhereSiteName: c.elsewhereSiteName,
        reservationId: c.reservation?.id ?? null,
        reservationStart: c.reservation?.startDate ?? null,
        reservationEnd: c.reservation?.endDate ?? null,
        activeFrom: c.reservation?.activeRange?.from ?? null,
        activeTo: c.reservation?.activeRange?.to ?? null,
        userId: c.reservation?.userId ?? null,
        userName: c.reservation?.userName ?? null,
        userPhone: c.reservation?.userPhone ?? null,
        userTrade: c.reservation?.userTrade ? TRADE_LABEL[c.reservation.userTrade] : null,
        note: c.reservation?.note ?? "",
        lineNotification: c.reservation?.lastNotification ? lineNotificationLabel(c.reservation.lastNotification, today) : null,
        reassignment: c.reservation ? reassignmentLabel(c.reservation.reassignments, today) : null,
      })),
    })),
  };
  return (
    <BoardView
      board={data}
      today={today}
      viewerUserId={viewer.operator.userId}
      date={date}
      site={site?.id ?? null}
      sites={sites}
      users={activeUsers.map((u) => ({ id: u.id, name: u.name }))}
      available={available.map(({ lift, site }) => ({
        id: lift.id,
        code: lift.code,
        serialNumber: lift.serialNumber,
        name: lift.name,
        siteId: site.id,
        siteName: site.name,
      }))}
    />
  );
}
