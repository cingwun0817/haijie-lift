import "server-only";
import { isDateString } from "@/lib/taipei-time";
import type { AuditLogQuery } from "@/reservation/rules";
import { isActorRole, isAuditAction, isChannel, type Lift, type Site, type User } from "@/reservation/types";
import type { AuditFilterValues } from "./audit-log-table";

/** 操作紀錄頁和下載 CSV 共用的網址參數 */
export type AuditSearchParams = Partial<Record<"from" | "to" | "user" | "lift" | "site" | "action" | "role" | "channel", string>>;

/**
 * 把網址參數轉成篩選條件；操作紀錄頁和下載 CSV 用同一個轉法，下載的內容才會和畫面一致。
 * 不認得的條件一律當作「全部」。
 */
export function auditFilterFromParams(
  params: AuditSearchParams,
  known: { users: readonly User[]; lifts: readonly Lift[]; sites: readonly Site[] },
): { filter: AuditFilterValues; query: AuditLogQuery } {
  const user = known.users.find((u) => String(u.id) === params.user);
  const lift = known.lifts.find((l) => String(l.id) === params.lift);
  const site = known.sites.find((s) => String(s.id) === params.site);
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
  return { filter, query };
}
