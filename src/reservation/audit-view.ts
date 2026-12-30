// 操作紀錄的顯示：把一筆紀錄轉成「誰、以什麼角色、透過哪個管道、對什麼、做了什麼」的文字。純函式，不讀資料庫。
// 使用者、自走車、廠區一律顯示目前的名字（改名之後，舊紀錄顯示新名字）；找不到時才用紀錄當時的摘要。
// 車號和出廠序號用紀錄當時的（之後換廠區、換車號都不影響過去的紀錄）；舊紀錄沒有記下時才用這台車現在的。

import {
  ACTOR_ROLE_LABEL,
  AUDIT_ACTION_LABEL,
  CHANNEL_LABEL,
  isActorRole,
  isAuditAction,
  isChannel,
  isTrade,
  liftCodeLabel,
  liftLabel,
  liftSerialLabel,
  ROLES,
  TRADE_LABEL,
  type AuditEntry,
  type Lift,
  type Reassignment,
  type Role,
  type Site,
  type User,
} from "./types";

/** 顯示操作紀錄時用到的目前資料 */
export type AuditLookups = {
  users: Map<number, Pick<User, "name">>;
  lifts: Map<number, Pick<Lift, "code" | "serialNumber" | "name" | "siteId">>;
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
  /**
   * 下載 CSV 的分欄，沒有時是空字串：
   * 廠區（當時的廠區，顯示目前的名字）、車號（當時的；進場檢查中時空著）、出廠序號（當時的）、自走車名稱（目前的）、
   * 預約日期範圍（跟預約有關的紀錄才有，例如 2026-12-20 – 2026-12-25；只有一天時只寫那一天）、對象使用者（被預約、被改派、被停用等的人，目前的名字）。
   */
  siteName: string;
  liftCode: string;
  liftSerialNumber: string;
  liftName: string;
  reservationDate: string;
  subjectName: string;
};

export type DescribeOptions = {
  /** 是否在補充說明裡放電話；下載 CSV 時不放個人資料 */
  withPhone?: boolean;
};

const CANCEL_REASON_LABEL: Record<string, string> = {
  "lift.maintenance_started": "自走車設成維修中",
  "lift.retired": "自走車除役",
  "user.disabled": "使用者被停用",
  "lift.moved": "自走車換廠區",
};

const FIELD_LABEL: Record<string, string> = { name: "名稱", note: "備註", phone: "電話", trade: "工種" };
const LIFT_FIELD_LABEL: Record<string, string> = { serialNumber: "出廠序號", code: "車號", name: "名稱", note: "備註" };
const USER_FIELD_LABEL: Record<string, string> = { ...FIELD_LABEL, name: "名字" };
const { phone: _phone, ...USER_FIELD_LABEL_WITHOUT_PHONE } = USER_FIELD_LABEL;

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
  if (key === "code") return liftCodeLabel(typeof value === "string" ? value : null);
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

/** 「2026-12-20 – 2026-12-25」；只有一天時只寫那一天；沒有日期時是空字串 */
function rangeText(from: unknown, to: unknown): string {
  const a = str(from);
  const b = str(to) || a;
  if (!a) return "";
  return a === b ? a : `${a} – ${b}`;
}

/** 只處理其中幾天時寫明是哪幾天，例如「2026-12-22 – 2026-12-23」；處理整段時是空字串 */
function partialDays(summary: Record<string, unknown>): string {
  const days = record(summary.days);
  const text = rangeText(days.from, days.to);
  return text && text !== rangeText(summary.startDate, summary.endDate) ? text : "";
}

/** 拆段時寫明拆出來的預約，例如「拆出預約 #12」 */
function splitText(summary: Record<string, unknown>): string {
  const ids = [num(summary.reassignedReservationId), num(summary.splitReservationId)].filter((id): id is number => id !== null);
  return ids.length > 0 ? `拆出預約 ${ids.map((id) => `#${id}`).join("、")}` : "";
}

function cancelledCount(summary: Record<string, unknown>): string {
  const ids = summary.cancelledReservationIds;
  return Array.isArray(ids) && ids.length > 0 ? `連帶取消 ${ids.length} 筆預約` : "";
}

/** 匯出操作紀錄時記下的篩選條件，例如「日期 2026-12-01～2026-12-15、使用者 王小明」；沒有條件時是「全部」 */
function exportFilterLabel(
  filter: Record<string, unknown>,
  names: { user: (id: number) => string; lift: (id: number) => string; site: (id: number) => string },
): string {
  const parts: string[] = [];
  const from = str(filter.from);
  const to = str(filter.to);
  if (from || to) parts.push(`日期 ${from}～${to}`);
  const userId = num(filter.userId);
  if (userId !== null) parts.push(`使用者 ${names.user(userId)}`);
  const liftId = num(filter.liftId);
  if (liftId !== null) parts.push(`自走車 ${names.lift(liftId)}`);
  const siteId = num(filter.siteId);
  if (siteId !== null) parts.push(`廠區 ${names.site(siteId)}`);
  if (isAuditAction(filter.action)) parts.push(`動作 ${AUDIT_ACTION_LABEL[filter.action]}`);
  if (isActorRole(filter.actorRole)) parts.push(`角色 ${ACTOR_ROLE_LABEL[filter.actorRole]}`);
  if (isChannel(filter.channel)) parts.push(`管道 ${CHANNEL_LABEL[filter.channel]}`);
  return parts.length > 0 ? parts.join("、") : "全部";
}

function userNameOf(lookups: AuditLookups, id: number | null, fallback = ""): string {
  return (id !== null ? lookups.users.get(id)?.name : undefined) ?? (fallback || (id !== null ? `使用者 #${id}` : ""));
}

/** 操作者目前的名字；系統管理員顯示「系統管理員」 */
function actorNameOf(entry: AuditEntry, lookups: AuditLookups): string {
  return entry.actor.type === "admin" ? ACTOR_ROLE_LABEL.system_admin : userNameOf(lookups, entry.actor.userId);
}

/** 廠區和自走車的稱呼 */
function namesOf(lookups: AuditLookups) {
  const siteName = (id: number | null, fallback = "") =>
    (id !== null ? lookups.sites.get(id)?.name : undefined) ?? fallback;
  const currentLift = (id: number | null) => (id !== null ? lookups.lifts.get(id) : undefined);
  /** 紀錄當時的車號：摘要裡有這個欄位（null 是進場檢查中）就用它，舊紀錄沒有時用這台車現在的 */
  const codeAtTheTime = (side: Record<string, unknown>, key: string, liftId: number | null): string | null => {
    if (key in side) return typeof side[key] === "string" ? (side[key] as string) : null;
    return currentLift(liftId)?.code ?? null;
  };
  return { siteName, currentLift, codeAtTheTime };
}

/** 改派紀錄裡原本和新的自走車：當時的廠區＋車號 */
function reassignedLifts(summary: Record<string, unknown>, lookups: AuditLookups): { fromLabel: string; toLabel: string } {
  const { siteName, codeAtTheTime } = namesOf(lookups);
  const label = (side: Record<string, unknown>) =>
    liftLabel(siteName(num(side.siteId), str(side.siteName)), codeAtTheTime(side, "liftCode", num(side.liftId)));
  return { fromLabel: label(record(summary.before)), toLabel: label(record(summary.after)) };
}

/**
 * 預約列表、車況表的改派經過裡原本和新的自走車：改派當時的廠區＋車子現在的出廠序號（#266）。
 * 找不到這台車時用紀錄當時記下的出廠序號
 */
function reassignedLiftSerials(summary: Record<string, unknown>, lookups: AuditLookups): { fromLabel: string; toLabel: string } {
  const { siteName, currentLift } = namesOf(lookups);
  const label = (side: Record<string, unknown>) =>
    liftSerialLabel(siteName(num(side.siteId), str(side.siteName)), currentLift(num(side.liftId))?.serialNumber ?? str(side.liftSerialNumber));
  return { fromLabel: label(record(summary.before)), toLabel: label(record(summary.after)) };
}

/** 一筆改派的操作紀錄轉成預約的改派經過。以天為單位的舊紀錄只有 date */
export function describeReassignment(entry: AuditEntry, lookups: AuditLookups): Reassignment {
  const s = entry.summary;
  const days = record(s.days);
  const from = str(days.from) || str(s.startDate) || str(s.date);
  return {
    id: entry.id,
    at: entry.occurredAt,
    actorName: actorNameOf(entry, lookups),
    days: { from, to: str(days.to) || str(s.endDate) || from },
    ...reassignedLiftSerials(s, lookups),
  };
}

export function describeAuditEntry(entry: AuditEntry, lookups: AuditLookups, options: DescribeOptions = {}): AuditEntryView {
  const withPhone = options.withPhone ?? true;
  const s = entry.summary;
  const userName = (id: number | null, fallback = "") => userNameOf(lookups, id, fallback);
  const { siteName, currentLift, codeAtTheTime } = namesOf(lookups);
  const serialAtTheTime = (value: unknown, liftId: number | null): string =>
    typeof value === "string" && value ? value : (currentLift(liftId)?.serialNumber ?? "");

  const actorName = actorNameOf(entry, lookups);

  let targetLabel: string;
  let site = "";
  let code: string | null = null;
  let serial = "";
  let liftName = "";
  let reservationDate = "";
  let subjectName = "";
  const id = entry.target.id;
  switch (entry.target.type) {
    case "site":
      site = siteName(id, str(s.name) || str(record(s.after).name));
      targetLabel = `廠區 ${site}`;
      break;
    case "lift": {
      const lift = lookups.lifts.get(id);
      // 換廠區記的是換過去的廠區和車號；其他動作記在摘要的最上層
      const side = entry.action === "lift.moved" && "after" in s ? record(s.after) : s;
      const recordedSite = num(side.siteId);
      site = recordedSite !== null ? siteName(recordedSite, str(side.siteName)) : lift ? siteName(lift.siteId) : "";
      code = codeAtTheTime(side, "code", id);
      serial = serialAtTheTime(s.serialNumber, id);
      liftName = lift?.name ?? str(s.name);
      targetLabel = `自走車 ${liftLabel(site, code)}`;
      break;
    }
    case "user":
      subjectName = userName(id, str(s.name));
      targetLabel = `使用者 ${subjectName}`;
      break;
    case "reservation":
    case "repair":
    case "uncharged_violation": {
      // 預約、報修和未充電違規記的是當時的廠區
      const liftId = num(s.liftId);
      site = siteName(num(s.siteId), str(s.siteName));
      code = codeAtTheTime(s, "liftCode", liftId);
      serial = serialAtTheTime(s.liftSerialNumber, liftId);
      liftName = currentLift(liftId)?.name ?? "";
      const label = liftLabel(site, code);
      if (entry.target.type === "reservation") {
        reservationDate = rangeText(s.startDate, s.endDate) || str(s.date);
        subjectName = userName(num(s.userId), str(s.userName));
        targetLabel = `預約 ${reservationDate} ${label}（${subjectName}）`;
      } else if (entry.target.type === "uncharged_violation") {
        subjectName = userName(num(s.userId), str(s.userName));
        targetLabel = `未充電違規 ${str(s.usageDate)} ${label}（${subjectName}）`;
      } else {
        targetLabel = `報修 ${label}`;
      }
      break;
    }
    case "uncharged_fine":
      subjectName = userName(num(s.userId), str(s.userName));
      targetLabel = `罰款收訖 ${str(s.month)}（${subjectName}）`;
      break;
    case "audit_log":
      targetLabel = "操作紀錄";
      break;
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
      detail = diff(s, LIFT_FIELD_LABEL);
      break;
    case "lift.maintenance_started":
    case "lift.retired":
      detail = cancelledCount(s);
      break;
    case "lift.moved": {
      const before = record(s.before);
      const after = record(s.after);
      detail = [
        `廠區：${siteName(num(before.siteId), str(before.siteName))} → ${siteName(num(after.siteId), str(after.siteName))}`,
        // 這次以前的換廠區不會換車號，沒有記下前後的車號
        "code" in before || "code" in after ? `車號：${fieldValue("code", before.code)} → ${fieldValue("code", after.code)}` : "",
        cancelledCount(s),
      ]
        .filter(Boolean)
        .join("；");
      break;
    }
    case "user.registered":
      detail = [withPhone && s.phone ? `電話：${str(s.phone)}` : "", isTrade(s.trade) ? `工種：${TRADE_LABEL[s.trade]}` : ""]
        .filter(Boolean)
        .join("；");
      break;
    case "user.disabled":
      detail = cancelledCount(s);
      break;
    case "user.updated":
      detail = diff(s, withPhone ? USER_FIELD_LABEL : USER_FIELD_LABEL_WITHOUT_PHONE);
      break;
    case "user.role_changed":
      detail = `角色：${roleLabel(s.before)} → ${roleLabel(s.after)}`;
      break;
    case "reservation.created":
      detail = str(s.note) ? `備註：${str(s.note)}` : "";
      break;
    case "reservation.cancelled": {
      const days = partialDays(s);
      detail = [
        days ? `取消 ${days}` : "",
        CANCEL_REASON_LABEL[str(s.reason)] ? `原因：${CANCEL_REASON_LABEL[str(s.reason)]}` : "",
        splitText(s),
      ]
        .filter(Boolean)
        .join("；");
      break;
    }
    case "reservation.ended_early":
      detail = str(record(s.days).from) ? `提早結束：${str(record(s.days).from)} 起釋出` : "";
      break;
    case "reservation.reassigned": {
      const { fromLabel, toLabel } = reassignedLifts(s, lookups);
      const days = partialDays(s);
      detail = [`${days ? `改派 ${days}：` : "自走車："}${fromLabel} → ${toLabel}`, splitText(s)]
        .filter(Boolean)
        .join("；");
      break;
    }
    case "repair.reported":
      detail = str(s.description) ? `故障描述：${str(s.description)}` : "";
      break;
    case "repair.resolved":
      detail = str(s.resolution) ? `處理說明：${str(s.resolution)}` : "";
      break;
    case "uncharged.reported":
      detail = str(s.usageDate) ? `使用日：${str(s.usageDate)}` : "";
      break;
    case "uncharged.revoked":
      detail = [str(s.usageDate) && `使用日：${str(s.usageDate)}`, str(s.reason) && `撤銷原因：${str(s.reason)}`].filter(Boolean).join("；");
      break;
    case "uncharged.fine_received":
      detail = [num(s.monthCount) !== null && `當時次數：${num(s.monthCount)} 次`, str(s.note) && `備註：${str(s.note)}`].filter(Boolean).join("；");
      break;
    case "uncharged.fine_cancelled":
      detail = str(s.reason) ? `取消原因：${str(s.reason)}` : "";
      break;
    case "audit_log.exported": {
      const names = {
        user: (userId: number) => userName(userId),
        lift: (liftId: number) => {
          const lift = lookups.lifts.get(liftId);
          return lift ? liftLabel(siteName(lift.siteId), lift.code) : `#${liftId}`;
        },
        site: (siteId: number) => siteName(siteId, `#${siteId}`),
      };
      detail = `篩選：${exportFilterLabel(record(s.filter), names)}；共 ${num(s.count) ?? 0} 筆`;
      break;
    }
  }

  return {
    entry,
    actorName,
    actorRoleLabel: ACTOR_ROLE_LABEL[entry.actorRole],
    channelLabel: CHANNEL_LABEL[entry.channel],
    actionLabel: AUDIT_ACTION_LABEL[entry.action],
    targetLabel,
    detail,
    siteName: site,
    liftCode: code ?? "",
    liftSerialNumber: serial,
    liftName,
    reservationDate,
    subjectName,
  };
}
