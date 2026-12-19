import { requireManager } from "@/auth/session";
import { formatTaipeiDateTime } from "@/lib/taipei-time";
import { AUDIT_LOG_PAGE_SIZE } from "@/reservation/rules";
import { ACTOR_ROLE_LABEL, ACTOR_ROLES, AUDIT_ACTION_LABEL, AUDIT_ACTIONS } from "@/reservation/types";
import { app } from "@/server/app";
import { liftOptionLabel } from "../lifts/lift-rows";
import { AuditLogTable, type AuditRow } from "./audit-log-table";
import { auditFilterFromParams, type AuditSearchParams } from "./filter";

export const dynamic = "force-dynamic";

/** 操作紀錄：只能查看，依發生時間由新到舊；可以依日期範圍、使用者、自走車、廠區、動作、角色、管道篩選，也可以下載 CSV */
export default async function AuditLogPage({ searchParams }: { searchParams: Promise<AuditSearchParams> }) {
  await requireManager();
  const params = await searchParams;
  const { rules } = app();
  const [users, lifts, sites] = await Promise.all([rules.queries.listUsers(), rules.queries.listLifts(), rules.queries.listSites()]);
  const { filter, query } = auditFilterFromParams(params, { users, lifts, sites });
  const { rows, truncated } = await rules.queries.auditLogPage(query);
  const siteName = new Map(sites.map((s) => [s.id, s.name]));
  // 只把畫面用得到的欄位傳給瀏覽器
  const data: AuditRow[] = rows.map((r) => ({
    id: r.entry.id,
    occurredAt: formatTaipeiDateTime(r.entry.occurredAt),
    actorName: r.actorName,
    isSystemAdmin: r.entry.actor.type === "admin",
    actorRole: r.entry.actorRole,
    actorRoleLabel: r.actorRoleLabel,
    channel: r.entry.channel,
    channelLabel: r.channelLabel,
    actionLabel: r.actionLabel,
    targetLabel: r.targetLabel,
    detail: r.detail,
  }));
  return (
    <AuditLogTable
      rows={data}
      truncated={truncated}
      limit={AUDIT_LOG_PAGE_SIZE}
      filter={filter}
      options={{
        users: users.map((u) => ({ value: u.id, label: u.name })),
        lifts: lifts.map((l) => ({ value: l.id, label: liftOptionLabel(l, siteName.get(l.siteId) ?? "") })),
        sites: sites.map((s) => ({ value: s.id, label: s.name })),
        actions: AUDIT_ACTIONS.map((a) => ({ value: a, label: AUDIT_ACTION_LABEL[a] })),
        roles: ACTOR_ROLES.map((r) => ({ value: r, label: ACTOR_ROLE_LABEL[r] })),
      }}
    />
  );
}
