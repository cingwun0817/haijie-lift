import { requireManager } from "@/auth/session";
import { isDateString, taipeiDate } from "@/lib/taipei-time";
import { TRADE_LABEL } from "@/reservation/types";
import { app } from "@/server/app";
import { BoardView, type BoardData } from "./board-view";
import { lineNotificationLabel, reassignmentLabel } from "./reservations/reservation-rows";

export const dynamic = "force-dynamic";

/**
 * 後台首頁：車況表（自走車 × 今天起每段 14 天，依廠區分組，可以翻到包含今天 + 43 天的那一段）
 * 與某一天可預約的自走車；可以篩選廠區。點空格子可以補登一段日期，點有預約的格子可以整段或其中幾天取消、改派。
 */
export default async function BoardPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; site?: string; page?: string }>;
}) {
  const viewer = await requireManager();
  const now = new Date();
  const today = taipeiDate(now);
  const { date: rawDate, site: rawSite, page: rawPage } = await searchParams;
  const date = rawDate && isDateString(rawDate) ? rawDate : today;
  const { rules } = app();
  const sites = await rules.queries.listSites();
  // 不認得的廠區一律當作「全部」
  const site = sites.find((s) => String(s.id) === rawSite);
  const filter = { siteId: site?.id };
  // 不認得的段數由規則模組當作第一段（超過最後一段時是最後一段）
  const page = rawPage && /^\d+$/.test(rawPage) ? Number(rawPage) : 0;
  const [board, available, openRepairs, activeUsers] = await Promise.all([
    rules.queries.board(now, { ...filter, page }),
    rules.queries.dayStatus(date, filter).then((days) => days.filter((d) => d.state === "available")),
    rules.queries.openRepairCounts(),
    rules.queries.listUsers({ status: "active" }),
  ]);
  // 只把畫面用得到的欄位傳給瀏覽器
  const data: BoardData = {
    page: board.page,
    lastPage: board.lastPage,
    dates: board.dates,
    rows: board.rows.map(({ lift, site, cells }) => ({
      lift: { id: lift.id, code: lift.code, serialNumber: lift.serialNumber, name: lift.name, siteId: site.id, siteName: site.name },
      openRepairs: openRepairs[lift.id] ?? 0,
      cells: cells.map((c) => ({
        date: c.date,
        state: c.state,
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
      // 停用的廠區不會有未除役的車，篩選只列出使用中的廠區
      sites={sites.filter((s) => s.status === "active").map((s) => ({ id: s.id, name: s.name }))}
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
