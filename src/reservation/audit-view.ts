// 操作紀錄的顯示：把一筆紀錄轉成「誰、以什麼角色、透過哪個管道、對什麼、做了什麼」的文字。純函式，不讀資料庫。
// 使用者、自走車、廠區一律顯示目前的名字（改名之後，舊紀錄顯示新名字）；找不到時才用紀錄當時的摘要。

import {
  ACTOR_ROLE_LABEL,
  AUDIT_ACTION_LABEL,
  CHANNEL_LABEL,
  isTrade,
  liftLabel,
  ROLES,
  TRADE_LABEL,
  type AuditEntry,
  type Lift,
  type Role,
  type Site,
  type User,
} from "./types";

/** 顯示操作紀錄時用到的目前資料 */
export type AuditLookups = {
  users: Map<number, Pick<User, "name">>;
  lifts: Map<number, Pick<Lift, "code" | "siteId">>;
  sites: Map<number, Pick<Site, "name">>;
};

/** 操作紀錄的一列 */
export type AuditEntryView = {
  entry: AuditEntry;
  /** 使用者顯示目前的名字；系統管理員顯示「系統管理員」 */
  actorName: string;
  /** 操作當時的角色，例如「管理者」 */
  actorRoleLabel: string;
  /** 操作管道：聊天室或平台 */
  channelLabel: string;
  /** 動作，例如「設定維修中」 */
  actionLabel: string;
  /** 操作對象，例如「自走車 北廠 A-01」 */
  targetLabel: string;
  /** 補充說明，例如「名稱：舊 → 新」；沒有時是空字串 */
  detail: string;
};

const CANCEL_REASON_LABEL: Record<string, string> = {
  "lift.maintenance_started": "自走車設成維修中",
  "lift.retired": "自走車除役",
  "user.disabled": "使用者被停用",
};

const FIELD_LABEL: Record<string, string> = { name: "名稱", note: "備註", phone: "電話", trade: "工種" };
const USER_FIELD_LABEL: Record<string, string> = { ...FIELD_LABEL, name: "名字" };

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function num(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function fieldValue(key: string, value: unknown): string {
  if (key === "trade") return isTrade(value) ? TRADE_LABEL[value] : "（未填）";
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  return text === "" ? "（空白）" : text;
}

/** 變更前後有差異的欄位，例如「名稱：舊 → 新」 */
function diff(summary: Record<string, unknown>, labels: Record<string, string>): string {
  const before = record(summary.before);
  const after = record(summary.after);
  return Object.keys(labels)
    .filter((key) => key in before || key in after)
    .filter((key) => (before[key] ?? null) !== (after[key] ?? null))
    .map((key) => `${labels[key]}：${fieldValue(key, before[key])} → ${fieldValue(key, after[key])}`)
    .join("；");
}

function roleLabel(value: unknown): string {
  return ROLES.includes(value as Role) ? ACTOR_ROLE_LABEL[value as Role] : str(value);
}

function cancelledCount(summary: Record<string, unknown>): string {
  const ids = summary.cancelledReservationIds;
  return Array.isArray(ids) && ids.length > 0 ? `連帶取消 ${ids.length} 筆預約` : "";
}

export function describeAuditEntry(entry: AuditEntry, lookups: AuditLookups): AuditEntryView {
  const s = entry.summary;
  const userName = (id: number | null, fallback = "") =>
    (id !== null ? lookups.users.get(id)?.name : undefined) ?? (fallback || (id !== null ? `使用者 #${id}` : ""));
  const siteName = (id: number | null, fallback = "") =>
    (id !== null ? lookups.sites.get(id)?.name : undefined) ?? fallback;
  const liftCode = (id: number | null, fallback = "") =>
    (id !== null ? lookups.lifts.get(id)?.code : undefined) ?? fallback;

  const actorName = entry.actor.type === "admin" ? ACTOR_ROLE_LABEL.system_admin : userName(entry.actor.userId);

  let targetLabel: string;
  const id = entry.target.id;
  switch (entry.target.type) {
    case "site":
      targetLabel = `廠區 ${siteName(id, str(s.name) || str(record(s.after).name))}`;
      break;
    case "lift": {
      const lift = lookups.lifts.get(id);
      const site = lift ? siteName(lift.siteId) : siteName(num(s.siteId), str(s.siteName));
      targetLabel = `自走車 ${liftLabel(site, lift?.code ?? str(s.code))}`;
      break;
    }
    case "user":
      targetLabel = `使用者 ${userName(id, str(s.name))}`;
      break;
    case "reservation":
    case "repair": {
      // 預約和報修記的是當時的廠區
      const label = liftLabel(siteName(num(s.siteId), str(s.siteName)), liftCode(num(s.liftId), str(s.liftCode)));
      targetLabel =
        entry.target.type === "reservation"
          ? `預約 ${str(s.date)} ${label}（${userName(num(s.userId), str(s.userName))}）`
          : `報修 ${label}`;
      break;
    }
  }

  let detail = "";
  switch (entry.action) {
    case "site.updated":
      detail = diff(s, { name: "名稱" });
      break;
    case "lift.created":
      detail = [`名稱：${fieldValue("name", s.name)}`, str(s.note) ? `備註：${str(s.note)}` : ""].filter(Boolean).join("；");
      break;
    case "lift.updated":
      detail = diff(s, FIELD_LABEL);
      break;
    case "lift.maintenance_started":
    case "lift.retired":
      detail = cancelledCount(s);
      break;
    case "lift.moved": {
      const before = record(s.before);
      const after = record(s.after);
      detail = `廠區：${siteName(num(before.siteId), str(before.siteName))} → ${siteName(num(after.siteId), str(after.siteName))}`;
      break;
    }
    case "user.registered":
      detail = [s.phone ? `電話：${str(s.phone)}` : "", isTrade(s.trade) ? `工種：${TRADE_LABEL[s.trade]}` : ""]
        .filter(Boolean)
        .join("；");
      break;
    case "user.disabled":
      detail = cancelledCount(s);
      break;
    case "user.updated":
      detail = diff(s, USER_FIELD_LABEL);
      break;
    case "user.role_changed":
      detail = `角色：${roleLabel(s.before)} → ${roleLabel(s.after)}`;
      break;
    case "reservation.cancelled":
      detail = CANCEL_REASON_LABEL[str(s.reason)] ? `原因：${CANCEL_REASON_LABEL[str(s.reason)]}` : "";
      break;
    case "reservation.reassigned": {
      const lift = (side: Record<string, unknown>) =>
        liftLabel(siteName(num(side.siteId), str(side.siteName)), liftCode(num(side.liftId), str(side.liftCode)));
      detail = `自走車：${lift(record(s.before))} → ${lift(record(s.after))}`;
      break;
    }
    case "repair.reported":
      detail = str(s.description) ? `故障描述：${str(s.description)}` : "";
      break;
    case "repair.resolved":
      detail = str(s.resolution) ? `處理說明：${str(s.resolution)}` : "";
      break;
  }

  return {
    entry,
    actorName,
    actorRoleLabel: ACTOR_ROLE_LABEL[entry.actorRole],
    channelLabel: CHANNEL_LABEL[entry.channel],
    actionLabel: AUDIT_ACTION_LABEL[entry.action],
    targetLabel,
    detail,
  };
}
