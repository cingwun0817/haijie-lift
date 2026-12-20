import { requireManager } from "@/auth/session";
import { formatDateLabel, formatTaipeiDateTime, isMonthString, taipeiMonth } from "@/lib/taipei-time";
import { liftLabel } from "@/reservation/types";
import { app } from "@/server/app";
import { UnchargedTable, type CountRow, type ViolationRow } from "./uncharged-table";

export const dynamic = "force-dynamic";

/**
 * 未充電違規：選月份（預設本月，台灣時間）列出當月每一筆違規和每人的違規次數，達 3 次以上的人標出來。
 * 違規算在使用日所在的月份。違規一律從 LINE 的未充電回報產生，這頁不能新增；可以撤銷記錯的違規（原因必填，不能復原）。
 * 次數達 3 次以上的人可以標記罰款收訖（備註選填），也可以取消按錯的標記（原因必填）
 */
export default async function UnchargedPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  await requireManager();
  const { month: rawMonth } = await searchParams;
  const thisMonth = taipeiMonth(new Date());
  // 不認得的月份一律當作本月
  const month = rawMonth && isMonthString(rawMonth) ? rawMonth : thisMonth;
  const report = await app().rules.queries.unchargedMonth(month);
  // 只把畫面用得到的欄位傳給瀏覽器
  const violations: ViolationRow[] = report.violations.map((v) => ({
    id: v.id,
    usageDate: v.usageDate,
    usageDateLabel: formatDateLabel(v.usageDate),
    lift: liftLabel(v.siteName, v.liftCode),
    liftName: v.liftName,
    serialNumber: v.serialNumber,
    userId: v.userId,
    userName: v.userName,
    reporterName: v.reporterName,
    reportedAt: formatTaipeiDateTime(v.reportedAt),
    status: v.status,
    revokerName: v.revokerName,
    revokedAt: v.revokedAt ? formatTaipeiDateTime(v.revokedAt) : null,
    revokeReason: v.revokeReason,
  }));
  const counts: CountRow[] = report.users.map((c) => ({
    ...c,
    fine: c.fine ? { ...c.fine, markedAt: formatTaipeiDateTime(c.fine.markedAt) } : null,
  }));
  return <UnchargedTable month={month} thisMonth={thisMonth} violations={violations} counts={counts} />;
}
