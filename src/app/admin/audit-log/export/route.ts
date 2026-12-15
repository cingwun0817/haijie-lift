import { formatTaipeiDateTimeSeconds } from "@/lib/taipei-time";
import { auditLogCsv } from "@/reservation/audit-csv";
import { app } from "@/server/app";
import { adminContext } from "../../admin-context";
import { auditFilterFromParams, type AuditSearchParams } from "../filter";

export const dynamic = "force-dynamic";

/**
 * 操作紀錄下載 CSV：網址參數和操作紀錄頁相同，輸出符合的全部紀錄，並寫一筆「匯出操作紀錄」。
 * 角色為使用者的人先被 adminContext 導回平台首頁；規則模組再檢查一次權限。
 */
export async function GET(request: Request): Promise<Response> {
  const ctx = await adminContext();
  const { rules } = app();
  const params = Object.fromEntries(new URL(request.url).searchParams) as AuditSearchParams;
  const [users, lifts, sites] = await Promise.all([rules.queries.listUsers(), rules.queries.listLifts(), rules.queries.listSites()]);
  const { query } = auditFilterFromParams(params, { users, lifts, sites });
  const result = await rules.commands.exportAuditLog(ctx, query);
  if (!result.ok) {
    return new Response(result.error.message, { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  // 例如 audit-log-20261215-140322.csv；中文檔名放在 filename*
  const stamp = formatTaipeiDateTimeSeconds(ctx.now).replaceAll("-", "").replaceAll(":", "").replace(" ", "-");
  const filename = `audit-log-${stamp}.csv`;
  return new Response(auditLogCsv(result.value), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(`操作紀錄-${stamp}.csv`)}`,
      "Cache-Control": "no-store",
    },
  });
}
