import { requireManager } from "@/auth/session";
import { isDateString, taipeiDate } from "@/lib/taipei-time";
import { TRADE_LABEL } from "@/reservation/types";
import { app } from "@/server/app";
import { BoardView, type BoardData } from "./board-view";

export const dynamic = "force-dynamic";

/** 後台首頁：車況表（自走車 × 今天起 14 天）與某一天可預約的自走車 */
export default async function BoardPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  await requireManager();
  const now = new Date();
  const today = taipeiDate(now);
  const { date: raw } = await searchParams;
  const date = raw && isDateString(raw) ? raw : today;
  const { rules } = app();
  const [board, available] = await Promise.all([rules.queries.board(now), rules.queries.availableLifts(date)]);
  // 只把畫面用得到的欄位傳給瀏覽器
  const data: BoardData = {
    dates: board.dates,
    rows: board.rows.map(({ lift, cells }) => ({
      lift: { id: lift.id, code: lift.code, name: lift.name },
      cells: cells.map((c) => ({
        date: c.date,
        state: c.state,
        userName: c.reservation?.userName ?? null,
        userPhone: c.reservation?.userPhone ?? null,
        userTrade: c.reservation?.userTrade ? TRADE_LABEL[c.reservation.userTrade] : null,
      })),
    })),
  };
  return (
    <BoardView
      board={data}
      today={today}
      date={date}
      available={available.map((l) => ({ id: l.id, code: l.code, name: l.name }))}
    />
  );
}
