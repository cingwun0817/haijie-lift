import { requireManager } from "@/auth/session";
import { formatTaipeiDateTime, isDateString } from "@/lib/taipei-time";
import { AUDIT_LOG_PAGE_SIZE, type AuditLogQuery } from "@/reservation/rules";
import { ACTOR_ROLE_LABEL, ACTOR_ROLES, AUDIT_ACTION_LABEL, AUDIT_ACTIONS, isActorRole, isAuditAction, isChannel, liftLabel } from "@/reservation/types";
import { app } from "@/server/app";
import { AuditLogTable, type AuditFilterValues, type AuditRow } from "./audit-log-table";

export const dynamic = "force-dynamic";

type Params = { from?: string; to?: string; user?: string; lift?: string; site?: string; action?: string; role?: string; channel?: string };

/** 操作紀錄：只能查看，依發生時間由新到舊；可以依日期範圍、使用者、自走車、廠區、動作、角色、管道篩選 */
export default async function AuditLogPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireManager();
  const params = await searchParams;
  const { rules } = app();
  const [users, lifts, sites] = await Promise.all([rules.queries.listUsers(), rules.queries.listLifts(), rules.queries.listSites()]);
  // 不認得的條件一律當作「全部」
  const user = users.find((u) => String(u.id) === params.user);
  const lift = lifts.find((l) => String(l.id) === params.lift);
  const site = sites.find((s) => String(s.id) === params.site);
  const filter: AuditFilterValues = {
    from: params.from && isDateString(params.from) ? params.from : null,
    to: params.to && isDateString(params.to) ? params.to : null,
    user: user?.id ?? null,
    lift: lift?.id ?? null,
    site: site?.id ?? null,
    action: isAuditAction(params.action) ? params.action : null,
    role: isActorRole(params.role) ? params.role : null,
    channel: isChannel(params.channel) ? params.channel : null,
  };
  const query: AuditLogQuery = {
    from: filter.from ?? undefined,
    to: filter.to ?? undefined,
    userId: filter.user ?? undefined,
    liftId: filter.lift ?? undefined,
    siteId: filter.site ?? undefined,
    action: filter.action ?? undefined,
    actorRole: filter.role ?? undefined,
    channel: filter.channel ?? undefined,
  };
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
        lifts: lifts.map((l) => ({ value: l.id, label: liftLabel(siteName.get(l.siteId) ?? "", l.code) })),
        sites: sites.map((s) => ({ value: s.id, label: s.name })),
        actions: AUDIT_ACTIONS.map((a) => ({ value: a, label: AUDIT_ACTION_LABEL[a] })),
        roles: ACTOR_ROLES.map((r) => ({ value: r, label: ACTOR_ROLE_LABEL[r] })),
      }}
    />
  );
}
