import { addDaysToDate, addMonthsToDate, formatDateLabel, isDateString, taipeiDate, taipeiDayStart } from "@/lib/taipei-time";
import { describeAuditEntry, type AuditEntryView, type AuditLookups } from "./audit-view";
import { can, canAssignRole, canManageUser, isRole, type Operator, type Permission } from "./permissions";
import { normalizePhone, PHONE_FORMAT_MESSAGE } from "./phone";
import { UniqueViolationError, type NewAuditEntry, type Store } from "./store";
import {
  ACTOR_ROLE_LABEL,
  isTrade,
  LIFT_STATUS_LABEL,
  SITE_NAME_MAX_LENGTH,
  USER_NAME_MAX_LENGTH,
  type Actor,
  liftLabel,
  type AuditEntry,
  type AuditFilter,
  type Board,
  type CommandContext,
  type CommandResult,
  type DateRange,
  type Lift,
  type LiftDay,
  type LiftDayState,
  type LiftStatus,
  type Notification,
  type MyReservation,
  type NotifiedLift,
  type RegistrationDraft,
  REPAIR_TEXT_MAX_LENGTH,
  SITE_LIFT_LIMIT,
  RESERVATION_NOTE_MAX_LENGTH,
  type RepairReport,
  type RepairReportView,
  type RepairStatus,
  type Reservation,
  type ReservationFilter,
  type ReservationListItem,
  type ReservationView,
  type Role,
  type RuleError,
  type Trade,
  type Site,
  type User,
  type ReservationDayCount,
  type UserDisableOutcome,
  type UserStatus,
} from "./types";

function fail(error: RuleError): { ok: false; error: RuleError } {
  return { ok: false, error };
}

function liftCodeTaken(site: Site, code: string): RuleError {
  return { code: "lift_code_taken", message: `${site.name}已經有編號「${code}」的自走車` };
}

function siteNameTaken(name: string): RuleError {
  return { code: "site_name_taken", message: `廠區「${name}」已經存在` };
}

function siteNotFound(): RuleError {
  return { code: "site_not_found", message: "找不到這個廠區" };
}

function siteDisabled(site: Site): RuleError {
  return { code: "site_disabled", message: `廠區「${site.name}」已停用，不能放入自走車` };
}

/** 廠區裡未除役的自走車數量（已除役的不計入） */
export function activeLiftCount(lifts: readonly Pick<Lift, "siteId" | "status">[], siteId: number): number {
  return lifts.filter((l) => l.siteId === siteId && l.status !== "retired").length;
}

/** 再放一台車進這個廠區會超過上限時，回傳擋下的原因 */
export function checkSiteHasRoom(site: Site, lifts: readonly Pick<Lift, "siteId" | "status">[]): RuleError | null {
  if (activeLiftCount(lifts, site.id) < SITE_LIFT_LIMIT) return null;
  return {
    code: "site_full",
    message: `廠區「${site.name}」已經有 ${SITE_LIFT_LIMIT} 台未除役的自走車，每個廠區最多 ${SITE_LIFT_LIMIT} 台；請先把不用的車除役或換到別的廠區`,
  };
}

function validateSiteName(raw: string): { ok: true; name: string } | { ok: false; error: RuleError } {
  const name = raw.trim();
  if (!name) return fail(invalid("廠區名稱不能空白"));
  if ([...name].length > SITE_NAME_MAX_LENGTH) return fail(invalid(`廠區名稱最多 ${SITE_NAME_MAX_LENGTH} 個字`));
  return { ok: true, name };
}

function invalid(message: string): RuleError {
  return { code: "invalid_input", message };
}

function validateUserName(raw: string): { ok: true; name: string } | { ok: false; error: RuleError } {
  const name = raw.trim();
  if (!name) return fail(invalid("名字不能空白"));
  if ([...name].length > USER_NAME_MAX_LENGTH) return fail(invalid(`名字最多 ${USER_NAME_MAX_LENGTH} 個字`));
  return { ok: true, name };
}

function validatePhone(raw: string): { ok: true; phone: string } | { ok: false; error: RuleError } {
  if (!raw.trim()) return fail(invalid("電話不能空白"));
  const phone = normalizePhone(raw);
  return phone ? { ok: true, phone } : fail(invalid(PHONE_FORMAT_MESSAGE));
}

function validateTrade(raw: unknown): { ok: true; trade: Trade } | { ok: false; error: RuleError } {
  return isTrade(raw) ? { ok: true, trade: raw } : fail(invalid("請從清單中選擇工種"));
}

function lineUserTaken(): RuleError {
  return { code: "line_user_taken", message: "這個 LINE 帳號已經綁定一位使用者" };
}

function userNotFound(): RuleError {
  return { code: "user_not_found", message: "找不到這位使用者" };
}

function liftNotFound(): RuleError {
  return { code: "lift_not_found", message: "找不到這台自走車" };
}

/** 「廠區＋編號」；找不到廠區時只顯示編號 */
function labelOf(lift: Lift, site: Site | null): string {
  return liftLabel(site?.name ?? "", lift.code);
}

function liftUnavailable(lift: Lift, site: Site | null): RuleError {
  return { code: "lift_unavailable", message: `自走車 ${labelOf(lift, site)} ${LIFT_STATUS_LABEL[lift.status]}，不能預約` };
}

function liftTaken(label: string, date: string, holder: User | null): RuleError {
  const by = holder ? `已被${holder.name}預約` : "已被預約";
  return { code: "lift_taken", message: `自走車 ${label} 在 ${formatDateLabel(date)}${by}，請改選別台` };
}

/**
 * 同一天已經有一筆有效預約；sameLift 表示就是想預約的這一台。
 * who 是被擋下的人：使用者自己預約時是「你」，管理者補登時是那位使用者的名字。
 */
function userHasReservation(date: string, label: string | null, sameLift = false, who = "你"): RuleError {
  const which = label ? `自走車 ${label}` : "一台自走車";
  const prefix = `${who}在 ${formatDateLabel(date)}已經預約了${which}`;
  return { code: "user_has_reservation", message: sameLift ? prefix : `${prefix}，一天只能預約一台` };
}

function repairNotFound(): RuleError {
  return { code: "repair_not_found", message: "找不到這筆報修" };
}

function repairAlreadyResolved(): RuleError {
  return { code: "repair_already_resolved", message: "這筆報修已經處理過了" };
}

function reservationNotFound(): RuleError {
  return { code: "reservation_not_found", message: "找不到這筆預約" };
}

function reservationNotActive(): RuleError {
  return { code: "reservation_not_active", message: "這筆預約已經取消了" };
}

function reassignSameLift(lift: Lift, site: Site | null): RuleError {
  return { code: "reassign_same_lift", message: `這筆預約已經是自走車 ${labelOf(lift, site)}，請選別台` };
}

function reservationReassigned(): RuleError {
  return { code: "reservation_reassigned", message: "這筆預約已被管理者改派到別台自走車" };
}

/** 規則模組內部使用的操作者：權限判斷的對象，加上原本的 Actor */
export type ResolvedOperator = Operator & { actor: Actor };

/** 操作紀錄裡和操作者有關的欄位：操作者、當時的角色、操作管道 */
function auditActor(op: ResolvedOperator): Pick<NewAuditEntry, "actor" | "actorRole" | "channel"> {
  return { actor: op.actor, actorRole: op.role, channel: op.channel };
}

const FORBIDDEN_MESSAGE: Record<Permission, string> = {
  "platform.view": "你的帳號目前不能使用平台",
  "platform.manage": "只有管理者可以執行這個動作",
  "sites.manage": "只有最高管理者可以維護廠區",
  "roles.assign": "只有最高管理者可以調整角色",
};

function forbidden(message: string): RuleError {
  return { code: "forbidden", message };
}

/** 調整角色的錯誤訊息 */
const CANNOT_CHANGE_OWN_ROLE = "不能調整自己的角色";
/** 首次加入：名字、電話、工種三項都填完才建立使用者 */
export type RegisterUserInput = { lineUserId: string; name: string; phone: string; trade: Trade };
/**
 * 管理者可以修改名字、電話、工種和備註；LINE 綁定不能修改。
 * 電話或工種沒有給（undefined）時維持原樣；電話給空字串、工種給 null 表示清除
 * （使用者下次點選單時會被引導補填）。
 */
export type UpdateUserInput = { name: string; note: string; phone?: string; trade?: Trade | null };
/** 使用者在聊天室補填缺少的資料：一次補一項 */
export type FillProfileInput = { phone: string } | { trade: Trade };

/** 使用者還缺的資料：先補電話、再補工種；都有了是 null */
export function missingProfileField(user: Pick<User, "phone" | "trade">): "phone" | "trade" | null {
  if (!user.phone) return "phone";
  if (!user.trade) return "trade";
  return null;
}

/** 使用者能預約的天數：今天到 RESERVATION_WINDOW_DAYS 天後 */
export const RESERVATION_WINDOW_DAYS = 14;

/**
 * 預約期間：台灣時間的今天到 RESERVATION_WINDOW_DAYS 天後（含頭尾）。
 * 使用者只能預約這段期間；車況表也顯示這段期間。
 */
export function reservationWindow(now: Date): DateRange {
  const from = taipeiDate(now);
  return { from, to: addDaysToDate(from, RESERVATION_WINDOW_DAYS) };
}

/** 使用者能不能預約這一天：日期格式正確，而且在預約期間內 */
export function checkUserReservableDate(now: Date, date: string): RuleError | null {
  if (!isDateString(date)) return invalid("日期格式不正確");
  const range = reservationWindow(now);
  if (date < range.from || date > range.to) {
    return { code: "date_out_of_range", message: `只能預約今天到 ${RESERVATION_WINDOW_DAYS} 天後的日期` };
  }
  return null;
}

/**
 * 使用者的取消期限：預約日前一天 23:59（台灣時間）以前。
 * 也就是說，台灣時間的今天必須早於預約日；當天和之後都不能取消。
 */
export function userCanCancel(now: Date, date: string): boolean {
  return taipeiDate(now) < date;
}

/** 過了取消期限時給使用者的說明；規則的錯誤訊息和 LINE 卡片共用 */
export const CANCEL_DEADLINE_MESSAGE = "預約當天不能取消，如需更改請聯絡管理者";

/** 預約相關操作紀錄的內容摘要；廠區是預約當時的廠區 */
function reservationSummary(
  r: Pick<Reservation, "date" | "liftId" | "siteId" | "userId">,
  lift: Lift | null,
  site: Site | null,
  user: User | null,
) {
  return {
    date: r.date,
    liftId: r.liftId,
    liftCode: lift?.code ?? "",
    siteId: r.siteId,
    siteName: site?.name ?? "",
    userId: r.userId,
    userName: user?.name ?? "",
  };
}

/** note：選填的備註 */
export type ReserveInput = { liftId: number; date: string; note?: string };

/** 預約備註：去掉頭尾空白，空白等於沒有備註；超過長度上限時擋下 */
export function validateReservationNote(raw: string | undefined): { ok: true; note: string } | { ok: false; error: RuleError } {
  const note = (raw ?? "").trim();
  if ([...note].length > RESERVATION_NOTE_MAX_LENGTH) return fail(invalid(`備註最多 ${RESERVATION_NOTE_MAX_LENGTH} 個字`));
  return { ok: true, note };
}

/** 日期範圍沒有上限時用的最後一天（MariaDB DATE 的上限） */
const LAST_DATE = "9999-12-31";

/** 日期範圍沒有下限時用的第一天（MariaDB DATE 的下限） */
const FIRST_DATE = "1000-01-01";

/** 已停用的使用者被擋下時的說明；預約、補填資料共用 */
const USER_DISABLED_MESSAGE = "你的帳號已停用，如有需要請聯絡管理者";

const LIFT_STATUSES: readonly LiftStatus[] = ["available", "maintenance", "retired"];

/** 自走車狀態變更寫入操作紀錄的動作 */
const LIFT_STATUS_ACTION = {
  maintenance: "lift.maintenance_started",
  available: "lift.maintenance_ended",
  retired: "lift.retired",
} as const;

/** 設定自走車狀態的結果：變更後的自走車，以及因此被取消的預約（依日期排序，給管理者改派） */
export type LiftStatusChange = { lift: Lift; cancelled: ReservationView[] };

/**
 * 自走車被設成維修中或已除役時要推播的通知：每位受影響的使用者一則，
 * 列出他在這台車上被取消的所有日期。依每位使用者最早的日期排序。
 */
export function liftStatusNotifications(
  lift: Lift,
  site: Site | null,
  status: Exclude<LiftStatus, "available">,
  cancelled: Pick<Reservation, "date" | "userId">[],
): Notification[] {
  const datesByUser = new Map<number, string[]>();
  for (const r of [...cancelled].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const dates = datesByUser.get(r.userId) ?? [];
    dates.push(r.date);
    datesByUser.set(r.userId, dates);
  }
  return [...datesByUser].map(([userId, dates]) => ({
    userId,
    kind: "reservation.cancelled_by_lift",
    lift: { id: lift.id, code: lift.code, name: lift.name, siteName: site?.name ?? "" },
    liftStatus: status,
    dates,
  }));
}

/** 推播裡稱呼一台自走車：編號、名稱，以及所在的廠區 */
function notifiedLift(lift: Pick<Lift, "id" | "code" | "name">, site: Site | null): NotifiedLift {
  return { id: lift.id, code: lift.code, name: lift.name, siteName: site?.name ?? "" };
}

/**
 * 管理者取消某位使用者的預約時要推播的通知：推播給預約的使用者本人。
 * 管理者取消的是自己的預約時，不推播。
 */
export function managerCancelNotifications(
  reservation: Pick<Reservation, "date" | "userId">,
  lift: Pick<Lift, "id" | "code" | "name">,
  site: Site | null,
  operatorUserId: number | null,
): Notification[] {
  if (reservation.userId === operatorUserId) return [];
  return [{ userId: reservation.userId, kind: "reservation.cancelled_by_manager", date: reservation.date, lift: notifiedLift(lift, site) }];
}

/**
 * 管理者改派某位使用者的預約時要推播的通知：推播給預約的使用者本人，寫出原本和新的自走車。
 * 管理者改派的是自己的預約時，不推播。
 */
export function reassignNotifications(
  reservation: Pick<Reservation, "date" | "userId">,
  from: { lift: Pick<Lift, "id" | "code" | "name">; site: Site | null },
  to: { lift: Pick<Lift, "id" | "code" | "name">; site: Site | null },
  operatorUserId: number | null,
): Notification[] {
  if (reservation.userId === operatorUserId) return [];
  return [
    {
      userId: reservation.userId,
      kind: "reservation.reassigned",
      date: reservation.date,
      from: notifiedLift(from.lift, from.site),
      to: notifiedLift(to.lift, to.site),
    },
  ];
}

/** 管理者補登：替某位已啟用的使用者預約某台自走車的某一天，可以附備註 */
export type AdminReserveInput = { userId: number; liftId: number; date: string; note?: string };

/** 預約管理頁一次最多列出的筆數 */
export const RESERVATION_LIST_PAGE_SIZE = 500;

/** 預約管理頁的篩選條件：日期範圍是台灣時間的日期（YYYY-MM-DD，含頭尾），格式不對的日期忽略 */
export type ReservationListQuery = Omit<ReservationFilter, "limit">;

/** 使用者報修：選好的自走車和故障描述 */
/** 操作紀錄頁一次最多列出的筆數 */
export const AUDIT_LOG_PAGE_SIZE = 500;

/** 操作紀錄頁的篩選條件：日期範圍是台灣時間的日期（YYYY-MM-DD，含頭尾），其他條件見 AuditFilter */
export type AuditLogQuery = Omit<AuditFilter, "since" | "until" | "limit"> & { from?: string; to?: string };

/** 把操作紀錄頁的篩選條件轉成儲存用的條件；格式不對的日期忽略。applied 是實際套用的條件（給匯出紀錄記下） */
function auditFilterOf(query: AuditLogQuery): { filter: AuditFilter; applied: AuditLogQuery } {
  const { from, to, ...rest } = query;
  const conditions = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) as typeof rest;
  const applied: AuditLogQuery = { ...conditions };
  const filter: AuditFilter = { ...conditions };
  if (from !== undefined && isDateString(from)) {
    applied.from = from;
    filter.since = taipeiDayStart(from);
  }
  if (to !== undefined && isDateString(to)) {
    applied.to = to;
    filter.until = taipeiDayStart(addDaysToDate(to, 1));
  }
  return { filter, applied };
}

/** 自走車詳細頁的時間軸一次往前看幾個月 */
export const LIFT_TIMELINE_MONTHS = 3;

/**
 * 自走車詳細頁的時間軸：since（台灣時間的日期，含）到現在這台車的操作紀錄，由新到舊。
 * earlier 是「看更早」要帶的 since；沒有更早的紀錄時是 null。
 */
export type LiftTimeline = { rows: AuditEntryView[]; since: string; earlier: string | null };

export type ReportRepairInput = { liftId: number; description: string };
/** 管理者處理報修：處理說明（選填） */
export type ResolveRepairInput = { resolution: string };

export type SiteInput = { name: string };

export type CreateLiftInput = { siteId: number; code: string; name: string; note: string };
/** 只能修改名稱和備註；編號建立後不變 */
export type UpdateLiftInput = { name: string; note: string };

/** 依 id 由小到大、去掉重複 */
function ascendingIds(ids: Iterable<number>): number[] {
  return [...new Set(ids)].sort((a, b) => a - b);
}

/**
 * 預約規則模組：封裝全部規則，介面分成「指令」與「查詢」兩類。
 * 指令都帶上 CommandContext（操作者與現在時間），並在同一個交易中寫入操作紀錄。
 */
export function createReservationRules(store: Store) {
  /**
   * 讀出操作者「目前」的角色和狀態。每個指令都重新讀，所以角色或狀態改變後，下一個請求就立刻生效。
   * channel 省略時：系統管理員視為平台，使用者視為聊天室。
   */
  async function resolveOperator(ctx: CommandContext): Promise<ResolvedOperator | RuleError> {
    if (ctx.actor.type === "admin") {
      return { actor: ctx.actor, role: "system_admin", channel: ctx.channel ?? "platform", status: null, userId: null };
    }
    const user = await store.users.findById(ctx.actor.userId);
    if (!user) return userNotFound();
    return { actor: ctx.actor, role: user.role, channel: ctx.channel ?? "chat", status: user.status, userId: user.id };
  }

  /** 操作者有這個權限時回傳操作者，否則回傳 forbidden */
  async function authorize(ctx: CommandContext, permission: Permission): Promise<ResolvedOperator | RuleError> {
    const op = await resolveOperator(ctx);
    if ("code" in op) return op.code === "user_not_found" ? forbidden(FORBIDDEN_MESSAGE["platform.view"]) : op;
    // 聊天室裡一律是使用者規則，回覆「需要什麼角色」；平台上帳號未啟用時，回覆不能使用平台
    if (op.channel === "platform" && !can(op, "platform.view")) return forbidden(FORBIDDEN_MESSAGE["platform.view"]);
    return can(op, permission) ? op : forbidden(FORBIDDEN_MESSAGE[permission]);
  }

  /** 管理者只能處理角色為使用者的人；最高管理者和系統管理員可以處理所有人 */
  function cannotManage(op: ResolvedOperator, target: User): RuleError | null {
    if (canManageUser(op, target)) return null;
    return forbidden(`${ACTOR_ROLE_LABEL[op.role]}只能處理角色為使用者的人，${target.name}是${ACTOR_ROLE_LABEL[target.role]}`);
  }

  /**
   * 補鎖上鎖計畫以外的列，依 id 由小到大。
   *
   * 上鎖順序：所有會寫預約或自走車的交易都依「廠區 → 自走車 → 使用者 → 預約」的順序先鎖再改，
   * 同一種有好幾個時依 id 由小到大，避免兩個交易各拿一半的鎖互等（死結）。
   * MariaDB 寫入預約時，外鍵檢查會對預約指到的自走車、使用者、廠區加共用鎖，所以這些也要先鎖好。
   *
   * 要鎖哪些列，常常要先讀過才知道（例如預約在哪台車上）。交易內不能先做一般讀取再鎖
   * （MariaDB 的一般讀取會建立讀取快照，之後的鎖定讀取會衝突），所以在交易外先讀出「上鎖計畫」，
   * 交易內照順序鎖住計畫裡的列，再鎖定讀取真正要改的預約。
   * 計畫只是提示：交易外讀到之後別人剛好改了資料（例如多了一筆預約、預約被改派），交易照樣以鎖住後讀到的為準完成，
   * 計畫外的列在任何一般讀取之前補鎖。補鎖不在原本的順序上，如果剛好和別的交易互等，MariaDB 會回報死結，
   * 由交易重試（withTransactionRetry）重來；不會因為計畫過時而失敗。
   */
  async function lockMissing(rows: { lock(id: number): Promise<unknown> }, needed: number[], planned: number[]): Promise<void> {
    for (const id of ascendingIds(needed.filter((id) => !planned.includes(id)))) await rows.lock(id);
  }

  const siteCommands = {
    /** 最高管理者新增廠區；名稱不能和既有的廠區重複 */
    async createSite(ctx: CommandContext, raw: SiteInput): Promise<CommandResult<Site>> {
      const op = await authorize(ctx, "sites.manage");
      if ("code" in op) return fail(op);
      const name = validateSiteName(raw.name);
      if (!name.ok) return name;
      if (await store.sites.findByName(name.name)) return fail(siteNameTaken(name.name));
      try {
        const site = await store.transaction(async (tx) => {
          const site = await tx.sites.insert({ name: name.name, status: "active" });
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: "site.created",
            target: { type: "site", id: site.id },
            summary: { name: site.name },
          });
          return site;
        });
        return { ok: true, value: site, notifications: [] };
      } catch (err) {
        if (err instanceof UniqueViolationError) return fail(siteNameTaken(name.name));
        throw err;
      }
    },

    /** 最高管理者修改廠區名稱；預約記的是廠區本身，所以舊的預約也會顯示新名稱 */
    async updateSite(ctx: CommandContext, siteId: number, raw: SiteInput): Promise<CommandResult<Site>> {
      const op = await authorize(ctx, "sites.manage");
      if ("code" in op) return fail(op);
      const name = validateSiteName(raw.name);
      if (!name.ok) return name;
      const existing = await store.sites.findByName(name.name);
      if (existing && existing.id !== siteId) return fail(siteNameTaken(name.name));
      try {
        const outcome = await store.transaction(async (tx): Promise<Site | RuleError> => {
          // 先鎖住廠區再做其他讀取：和停用、啟用同一個廠區不會交錯
          const before = await tx.sites.lock(siteId);
          if (!before) return siteNotFound();
          const after = await tx.sites.update(siteId, { name: name.name });
          if (!after) return siteNotFound();
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: "site.updated",
            target: { type: "site", id: siteId },
            summary: { before: { name: before.name }, after: { name: after.name } },
          });
          return after;
        });
        if ("code" in outcome) return fail(outcome);
        return { ok: true, value: outcome, notifications: [] };
      } catch (err) {
        if (err instanceof UniqueViolationError) return fail(siteNameTaken(name.name));
        throw err;
      }
    },

    /**
     * 最高管理者停用廠區（廠區不能刪除）。
     * 廠區裡還有沒除役的自走車時擋下：要先把車除役，或換到別的廠區。
     */
    async disableSite(ctx: CommandContext, siteId: number): Promise<CommandResult<Site>> {
      const op = await authorize(ctx, "sites.manage");
      if ("code" in op) return fail(op);
      const outcome = await store.transaction(async (tx): Promise<Site | RuleError> => {
        // 先鎖住廠區，再做任何一般讀取：新增自走車、換廠區也會先鎖住目的廠區，
        // 所以停用時讀到的車一定包含已經放進來的車，之後也不會再有車放進來
        const before = await tx.sites.lock(siteId);
        if (!before) return siteNotFound();
        if (before.status === "disabled") return { code: "site_disabled", message: `廠區「${before.name}」已經停用` };
        const remaining = (await tx.lifts.list()).filter((l) => l.siteId === siteId && l.status !== "retired");
        if (remaining.length > 0) {
          const codes = remaining.map((l) => l.code).join("、");
          return {
            code: "site_has_lifts",
            message: `廠區「${before.name}」還有 ${remaining.length} 台未除役的自走車（${codes}），請先除役或換到別的廠區`,
          };
        }
        const after = await tx.sites.update(siteId, { status: "disabled" });
        if (!after) return siteNotFound();
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "site.disabled",
          target: { type: "site", id: siteId },
          summary: { name: after.name },
        });
        return after;
      });
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome, notifications: [] };
    },

    /** 最高管理者重新啟用停用的廠區 */
    async enableSite(ctx: CommandContext, siteId: number): Promise<CommandResult<Site>> {
      const op = await authorize(ctx, "sites.manage");
      if ("code" in op) return fail(op);
      const outcome = await store.transaction(async (tx): Promise<Site | RuleError> => {
        const before = await tx.sites.lock(siteId);
        if (!before) return siteNotFound();
        if (before.status === "active") return invalid(`廠區「${before.name}」已經在使用中`);
        const after = await tx.sites.update(siteId, { status: "active" });
        if (!after) return siteNotFound();
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "site.enabled",
          target: { type: "site", id: siteId },
          summary: { name: after.name },
        });
        return after;
      });
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome, notifications: [] };
    },
  };

  const commands = {
    /** 新增自走車到某個使用中的廠區；編號在同一廠區內不能重複，廠區未除役的車最多 SITE_LIFT_LIMIT 台 */
    async createLift(ctx: CommandContext, raw: CreateLiftInput): Promise<CommandResult<Lift>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const input = { code: raw.code.trim(), name: raw.name.trim(), note: raw.note.trim() };
      if (!input.code) return fail(invalid("自走車編號不能空白"));
      if (!input.name) return fail(invalid("自走車名稱不能空白"));
      try {
        const outcome = await store.transaction(async (tx): Promise<Lift | RuleError> => {
          // 先鎖住廠區，再確認狀態：管理者可能剛好同時停用這個廠區。
          // 同一個廠區的新增也因此排隊，第二筆會看到第一筆的編號
          const site = await tx.sites.lock(raw.siteId);
          if (!site) return siteNotFound();
          if (site.status !== "active") return siteDisabled(site);
          if (await tx.lifts.findByCode(site.id, input.code)) return liftCodeTaken(site, input.code);
          // 廠區鎖讓同一個廠區的新增、換入排隊，所以這裡數到的車包含先完成的那幾筆
          const full = checkSiteHasRoom(site, await tx.lifts.list());
          if (full) return full;
          const lift = await tx.lifts.insert({ ...input, siteId: site.id, status: "available" });
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: "lift.created",
            target: { type: "lift", id: lift.id },
            summary: { siteId: site.id, siteName: site.name, code: lift.code, name: lift.name, note: lift.note },
          });
          return lift;
        });
        if ("message" in outcome) return fail(outcome);
        return { ok: true, value: outcome, notifications: [] };
      } catch (err) {
        // 有廠區鎖時不會發生；保留給沒有鎖定的儲存實作
        if (!(err instanceof UniqueViolationError)) throw err;
        const site = await store.sites.findById(raw.siteId);
        return fail(liftCodeTaken(site ?? { id: raw.siteId, name: "", status: "active" }, input.code));
      }
    },

    /**
     * 管理者幫自走車換廠區。這台車今天（台灣時間）以後還有有效預約時擋下，
     * 因為那些預約記的是原本的廠區；新廠區要是使用中，而且沒有同編號的車。
     */
    async moveLift(ctx: CommandContext, liftId: number, siteId: number): Promise<CommandResult<Lift>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const today = taipeiDate(ctx.now);
      try {
        const outcome = await store.transaction(async (tx): Promise<Lift | RuleError> => {
          // 依上鎖順序先鎖住新廠區、自走車和它之後的有效預約，再做一般讀取
          // （MariaDB 的一般讀取會建立讀取快照，之後的鎖定讀取會衝突）。
          // 鎖住新廠區再確認狀態：和停用新廠區、把別的車放進新廠區不會交錯
          const to = await tx.sites.lock(siteId);
          // 鎖住自走車：和預約、設定狀態不會交錯，預約記下的廠區一定是換之前或換之後的
          const before = await tx.lifts.lock(liftId);
          if (!before) return liftNotFound();
          const upcoming = await tx.reservations.lockActiveForLift(liftId, today);
          if (!to) return siteNotFound();
          const from = before.siteId === to.id ? to : await tx.sites.findById(before.siteId);
          if (before.siteId === to.id) return invalid(`自走車 ${labelOf(before, from)} 已經在${to.name}`);
          if (to.status !== "active") return siteDisabled(to);
          if (upcoming.length > 0) {
            const dates = upcoming.map((r) => formatDateLabel(r.date)).join("、");
            return {
              code: "lift_has_reservations",
              message: `自走車 ${labelOf(before, from)} 之後還有 ${upcoming.length} 筆有效預約（${dates}），請先取消或改派再換廠區`,
            };
          }
          if (await tx.lifts.findByCode(to.id, before.code)) return liftCodeTaken(to, before.code);
          // 已除役的車也可以換廠區（不計入上限），只有未除役的車會讓新廠區超過上限
          if (before.status !== "retired") {
            const full = checkSiteHasRoom(to, await tx.lifts.list());
            if (full) return full;
          }
          const after = await tx.lifts.update(liftId, { siteId: to.id });
          if (!after) return liftNotFound();
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: "lift.moved",
            target: { type: "lift", id: liftId },
            summary: {
              code: before.code,
              before: { siteId: before.siteId, siteName: from?.name ?? "" },
              after: { siteId: to.id, siteName: to.name },
            },
          });
          return after;
        });
        if ("message" in outcome) return fail(outcome);
        return { ok: true, value: outcome, notifications: [] };
      } catch (err) {
        if (!(err instanceof UniqueViolationError)) throw err;
        const [lift, site] = await Promise.all([store.lifts.findById(liftId), store.sites.findById(siteId)]);
        return fail(liftCodeTaken(site ?? { id: siteId, name: "", status: "active" }, lift?.code ?? ""));
      }
    },

    async updateLift(
      ctx: CommandContext,
      liftId: number,
      raw: UpdateLiftInput,
    ): Promise<CommandResult<Lift>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const input = { name: raw.name.trim(), note: raw.note.trim() };
      if (!input.name) return fail(invalid("自走車名稱不能空白"));
      const lift = await store.transaction(async (tx) => {
        const before = await tx.lifts.findById(liftId);
        if (!before) return null;
        const after = await tx.lifts.update(liftId, { name: input.name, note: input.note });
        if (!after) return null;
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "lift.updated",
          target: { type: "lift", id: liftId },
          summary: {
            siteId: before.siteId,
            code: before.code,
            before: { name: before.name, note: before.note },
            after: { name: after.name, note: after.note },
          },
        });
        return after;
      });
      if (!lift) return fail({ code: "lift_not_found", message: "找不到這台自走車" });
      return { ok: true, value: lift, notifications: [] };
    },

    /**
     * 管理者設定自走車狀態：設成維修中、解除維修中（回到可預約）、或除役。
     * 設成維修中或除役時，在同一個交易中取消這台車台灣時間今天以後的所有有效預約，
     * 每筆取消都寫入操作紀錄，並對每位受影響的使用者產生一則通知。
     * 解除維修中時，之前被取消的預約不會恢復。已除役是永久的，不能再變更。
     */
    async setLiftStatus(ctx: CommandContext, liftId: number, status: LiftStatus): Promise<CommandResult<LiftStatusChange>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      if (!LIFT_STATUSES.includes(status)) return fail(invalid("自走車狀態不正確"));
      const today = taipeiDate(ctx.now);
      // 上鎖計畫：這台車今天以後有效預約的使用者（連帶取消時外鍵檢查要鎖使用者，見上鎖順序的說明）
      const userIds =
        status === "available"
          ? []
          : (await store.reservations.list({ liftId, from: today })).filter((r) => r.status === "active").map((r) => r.userId);
      const outcome = await store.transaction(async (tx): Promise<(LiftStatusChange & { site: Site | null }) | RuleError> => {
        // 依上鎖順序先鎖住自走車、預約的使用者和有效預約，再做任何一般讀取：
        // 鎖住自走車後，別人不能同時預約這台車；鎖住預約後，使用者不能同時取消它們
        const before = await tx.lifts.lock(liftId);
        if (!before) return liftNotFound();
        if (before.status === "retired") {
          return { code: "lift_retired", message: `自走車 ${labelOf(before, await tx.sites.findById(before.siteId))} 已除役，不能再變更狀態` };
        }
        if (before.status === status) {
          return {
            code: "lift_status_unchanged",
            message: `自走車 ${labelOf(before, await tx.sites.findById(before.siteId))} 已經是${LIFT_STATUS_LABEL[status]}`,
          };
        }
        for (const id of ascendingIds(userIds)) await tx.users.lock(id);
        // 已經鎖住車，不會再有新的預約進來，這裡鎖到的就是全部要取消的預約
        const toCancel = status === "available" ? [] : await tx.reservations.lockActiveForLift(liftId, today);
        // 計畫之後才成立的預約：補鎖它的使用者（見上鎖順序的說明）
        await lockMissing(tx.users, toCancel.map((r) => r.userId), userIds);
        // 一般讀取放在鎖定之後。有之後的有效預約時不能換廠區，所以要取消的預約記的都是車子現在的廠區
        const site = await tx.sites.findById(before.siteId);
        const after = await tx.lifts.update(liftId, { status });
        if (!after) return liftNotFound();
        const cancelled: ReservationView[] = [];
        for (const r of toCancel) {
          const done = await tx.reservations.cancel(r.id, { at: ctx.now, by: ctx.actor });
          // 已經鎖住，不會被別人取消；萬一發生就整筆撤回，避免只取消一部分
          if (!done) throw new Error(`預約 ${r.id} 取消失敗`);
          const user = await tx.users.findById(done.userId);
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: "reservation.cancelled",
            target: { type: "reservation", id: done.id },
            summary: { ...reservationSummary(done, after, site, user), reason: LIFT_STATUS_ACTION[status] },
          });
          cancelled.push({ ...done, userName: user?.name ?? "", userPhone: user?.phone ?? null, userTrade: user?.trade ?? null });
        }
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: LIFT_STATUS_ACTION[status],
          target: { type: "lift", id: liftId },
          summary: {
            siteId: after.siteId,
            code: after.code,
            before: before.status,
            after: after.status,
            cancelledReservationIds: cancelled.map((r) => r.id),
          },
        });
        return { lift: after, site, cancelled };
      });
      if ("code" in outcome) return fail(outcome);
      const notifications =
        status === "available" ? [] : liftStatusNotifications(outcome.lift, outcome.site, status, outcome.cancelled);
      return { ok: true, value: { lift: outcome.lift, cancelled: outcome.cancelled }, notifications };
    },
  };

  const userCommands = {
    /**
     * 首次加入的第一步：留下名字。還沒建立使用者，名字先存在草稿裡；
     * 重新回覆名字時覆寫草稿（電話也一併清掉，從頭再填一次）。
     */
    async saveRegistrationName(
      ctx: { now: Date },
      raw: { lineUserId: string; name: string },
    ): Promise<CommandResult<RegistrationDraft>> {
      const lineUserId = raw.lineUserId.trim();
      if (!lineUserId) return fail(invalid("LINE user ID 不能空白"));
      const name = validateUserName(raw.name);
      if (!name.ok) return name;
      if (await store.users.findByLineUserId(lineUserId)) return fail(lineUserTaken());
      const draft = await store.registrationDrafts.save({ lineUserId, name: name.name, phone: null, updatedAt: ctx.now });
      return { ok: true, value: draft, notifications: [] };
    },

    /** 首次加入的第二步：留下電話。必須先留過名字。 */
    async saveRegistrationPhone(
      ctx: { now: Date },
      raw: { lineUserId: string; phone: string },
    ): Promise<CommandResult<RegistrationDraft>> {
      const lineUserId = raw.lineUserId.trim();
      if (await store.users.findByLineUserId(lineUserId)) return fail(lineUserTaken());
      const draft = await store.registrationDrafts.findByLineUserId(lineUserId);
      if (!draft) return fail(invalid("請先回覆你的名字"));
      const phone = validatePhone(raw.phone);
      if (!phone.ok) return phone;
      const saved = await store.registrationDrafts.save({ ...draft, phone: phone.phone, updatedAt: ctx.now });
      return { ok: true, value: saved, notifications: [] };
    },

    /**
     * 首次加入的最後一步：名字、電話、工種都填完後，建立待啟用的使用者並綁定 LINE user ID，
     * 同時刪除草稿。這時使用者還不存在，所以只帶現在時間；操作紀錄的操作者是新建立的使用者本人。
     */
    async registerUser(ctx: { now: Date }, raw: RegisterUserInput): Promise<CommandResult<User>> {
      const lineUserId = raw.lineUserId.trim();
      if (!lineUserId) return fail(invalid("LINE user ID 不能空白"));
      const name = validateUserName(raw.name);
      if (!name.ok) return name;
      const phone = validatePhone(raw.phone);
      if (!phone.ok) return phone;
      const trade = validateTrade(raw.trade);
      if (!trade.ok) return trade;
      if (await store.users.findByLineUserId(lineUserId)) return fail(lineUserTaken());
      try {
        const user = await store.transaction(async (tx) => {
          const user = await tx.users.insert({
            lineUserId,
            name: name.name,
            phone: phone.phone,
            trade: trade.trade,
            status: "pending",
            role: "user",
            note: "",
            createdAt: ctx.now,
          });
          await tx.registrationDrafts.delete(lineUserId);
          await tx.auditLog.append({
            occurredAt: ctx.now,
            actor: { type: "user", userId: user.id },
            actorRole: user.role,
            channel: "chat",
            action: "user.registered",
            target: { type: "user", id: user.id },
            summary: { name: user.name, phone: user.phone, trade: user.trade },
          });
          return user;
        });
        return { ok: true, value: user, notifications: [] };
      } catch (err) {
        if (err instanceof UniqueViolationError) return fail(lineUserTaken());
        throw err;
      }
    },

    /**
     * 電話和工種出現之前就加入的使用者，在聊天室補填缺少的那一項。
     * 已經填過的資料只能由管理者修改；已停用的使用者不能補填。
     */
    async fillProfile(ctx: CommandContext, raw: FillProfileInput): Promise<CommandResult<User>> {
      if (ctx.actor.type !== "user") return fail({ code: "forbidden", message: "只有使用者可以補填自己的資料" });
      const userId = ctx.actor.userId;
      let patch: { phone: string } | { trade: Trade };
      if ("phone" in raw) {
        const phone = validatePhone(raw.phone);
        if (!phone.ok) return phone;
        patch = { phone: phone.phone };
      } else {
        const trade = validateTrade(raw.trade);
        if (!trade.ok) return trade;
        patch = { trade: trade.trade };
      }
      const field = "phone" in patch ? "phone" : "trade";
      const op = await resolveOperator(ctx);
      if ("code" in op) return fail(op);
      const outcome = await store.transaction(async (tx): Promise<User | RuleError> => {
        const before = await tx.users.findById(userId);
        if (!before) return userNotFound();
        if (before.status === "disabled") {
          return { code: "user_not_active", message: USER_DISABLED_MESSAGE };
        }
        if (before[field]) {
          return invalid(`${field === "phone" ? "電話" : "工種"}已經填過了，如需修改請聯絡管理者`);
        }
        const after = await tx.users.update(userId, patch);
        if (!after) return userNotFound();
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "user.updated",
          target: { type: "user", id: userId },
          summary: { before: { [field]: before[field] }, after: { [field]: after[field] } },
        });
        return after;
      });
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome, notifications: [] };
    },
  };

  const adminUserCommands = {
    /**
     * 管理者啟用使用者（待啟用的人第一次啟用，或已停用的人重新啟用）；產生一則給他本人的通知。
     * 重新啟用時，停用時被取消的預約不會恢復。
     */
    async activateUser(ctx: CommandContext, userId: number): Promise<CommandResult<User>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const outcome = await store.transaction(async (tx): Promise<User | RuleError> => {
        const before = await tx.users.lock(userId);
        if (!before) return userNotFound();
        const denied = cannotManage(op, before);
        if (denied) return denied;
        if (before.status === "active") return { code: "user_already_active", message: "這位使用者已經啟用" };
        const after = await tx.users.update(userId, { status: "active" });
        if (!after) return userNotFound();
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "user.activated",
          target: { type: "user", id: userId },
          summary: { name: after.name, before: before.status, after: after.status },
        });
        return after;
      });
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome, notifications: [{ userId, kind: "user.activated" }] };
    },

    /**
     * 管理者停用使用者（例如離職）。在同一個交易中取消他台灣時間今天以後的所有有效預約，
     * 每筆取消和停用本身都寫入操作紀錄；不推播通知。不能停用自己。
     */
    async disableUser(ctx: CommandContext, userId: number): Promise<CommandResult<UserDisableOutcome>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      if (op.userId === userId) return fail(forbidden("不能停用自己"));
      const today = taipeiDate(ctx.now);
      // 上鎖計畫：他今天以後有效預約的車（連帶取消時外鍵檢查要鎖車，見上鎖順序的說明）
      const liftIds = (await store.reservations.listActiveForUser(userId, today)).map((r) => r.liftId);
      const outcome = await store.transaction(async (tx): Promise<UserDisableOutcome | RuleError> => {
        // 依上鎖順序先鎖住預約的車、使用者和他的有效預約，再做任何一般讀取：
        // 鎖住使用者後，他不能同時預約；鎖住預約後，他不能同時取消它們
        for (const id of ascendingIds(liftIds)) await tx.lifts.lock(id);
        const before = await tx.users.lock(userId);
        if (!before) return userNotFound();
        const denied = cannotManage(op, before);
        if (denied) return denied;
        if (before.status === "disabled") {
          return { code: "user_already_disabled", message: `${before.name}已經停用` };
        }
        // 已經鎖住使用者，他不會再有新的預約，這裡鎖到的就是全部要取消的預約
        const toCancel = await tx.reservations.lockActiveForUser(userId, today);
        // 計畫之後才成立或被改派的預約：補鎖它的車（見上鎖順序的說明）
        await lockMissing(tx.lifts, toCancel.map((r) => r.liftId), liftIds);
        const after = await tx.users.update(userId, { status: "disabled" });
        if (!after) return userNotFound();
        const cancelled: Reservation[] = [];
        for (const r of toCancel) {
          const done = await tx.reservations.cancel(r.id, { at: ctx.now, by: ctx.actor });
          // 已經鎖住，不會被別人取消；萬一發生就整筆撤回，避免只取消一部分
          if (!done) throw new Error(`預約 ${r.id} 取消失敗`);
          const [lift, site] = await Promise.all([tx.lifts.findById(done.liftId), tx.sites.findById(done.siteId)]);
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: "reservation.cancelled",
            target: { type: "reservation", id: done.id },
            summary: { ...reservationSummary(done, lift, site, after), reason: "user.disabled" },
          });
          cancelled.push(done);
        }
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "user.disabled",
          target: { type: "user", id: userId },
          summary: {
            name: after.name,
            before: before.status,
            after: after.status,
            cancelledReservationIds: cancelled.map((r) => r.id),
          },
        });
        return { user: after, cancelled };
      });
      if ("code" in outcome) return fail(outcome);
      // 停用連帶取消不推播
      return { ok: true, value: outcome, notifications: [] };
    },

    async updateUser(ctx: CommandContext, userId: number, raw: UpdateUserInput): Promise<CommandResult<User>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const name = validateUserName(raw.name);
      if (!name.ok) return name;
      const note = raw.note.trim();
      // 電話留空表示清除；有填就要符合格式
      let phone: string | null | undefined;
      if (raw.phone !== undefined) {
        if (raw.phone.trim()) {
          const checked = validatePhone(raw.phone);
          if (!checked.ok) return checked;
          phone = checked.phone;
        } else {
          phone = null;
        }
      }
      let trade: Trade | null | undefined;
      if (raw.trade !== undefined) {
        if (raw.trade === null) {
          trade = null;
        } else {
          const checked = validateTrade(raw.trade);
          if (!checked.ok) return checked;
          trade = checked.trade;
        }
      }
      const outcome = await store.transaction(async (tx): Promise<User | RuleError> => {
        const before = await tx.users.findById(userId);
        if (!before) return userNotFound();
        const denied = cannotManage(op, before);
        if (denied) return denied;
        const after = await tx.users.update(userId, { name: name.name, note, phone, trade });
        if (!after) return userNotFound();
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "user.updated",
          target: { type: "user", id: userId },
          summary: {
            before: { name: before.name, note: before.note, phone: before.phone, trade: before.trade },
            after: { name: after.name, note: after.note, phone: after.phone, trade: after.trade },
          },
        });
        return after;
      });
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome, notifications: [] };
    },

    /**
     * 調整角色：只有最高管理者和系統管理員可以，而且不能改自己的角色。
     * 角色沒有改變時不寫操作紀錄。
     */
    async changeUserRole(ctx: CommandContext, userId: number, role: Role): Promise<CommandResult<User>> {
      const op = await authorize(ctx, "roles.assign");
      if ("code" in op) return fail(op);
      if (!isRole(role)) return fail(invalid("角色不正確"));
      if (!canAssignRole(op, { id: userId })) return fail(forbidden(CANNOT_CHANGE_OWN_ROLE));
      const outcome = await store.transaction(async (tx): Promise<User | RuleError> => {
        const before = await tx.users.findById(userId);
        if (!before) return userNotFound();
        if (before.role === role) return before;
        const after = await tx.users.update(userId, { role });
        if (!after) return userNotFound();
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "user.role_changed",
          target: { type: "user", id: userId },
          summary: { name: after.name, before: before.role, after: after.role },
        });
        return after;
      });
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome, notifications: [] };
    },
  };

  const reservationCommands = {
    /**
     * 使用者替自己預約某台自走車的某一天；送出即成立，不用審核。
     * note 是選填的備註（頭尾空白會去掉）；沒有給或空白時不記備註。
     */
    async reserve(ctx: CommandContext, input: ReserveInput): Promise<CommandResult<Reservation>> {
      const note = validateReservationNote(input.note);
      if (!note.ok) return note;
      const checked = await precheckReserve(ctx, input);
      if ("code" in checked) return fail(checked);
      const { op, user, lift, site } = checked;
      return insertReservation(ctx, op, { user, lift, site, date: input.date, note: note.note }, USER_DISABLED_MESSAGE, "你");
    },

    /**
     * 管理者補登：替任何已啟用的使用者預約，任何日期都可以（包括過去），不受 14 天上限限制；
     * 仍然遵守「一天一車一人」，維修中、已除役的自走車也不能預約。不推播。
     */
    async adminReserve(ctx: CommandContext, input: AdminReserveInput): Promise<CommandResult<Reservation>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const userId = Number(input.userId);
      const date = input.date;
      if (!isDateString(date)) return fail(invalid("日期格式不正確"));
      const note = validateReservationNote(input.note);
      if (!note.ok) return note;
      const user = await store.users.findById(userId);
      if (!user) return fail(userNotFound());
      if (user.status !== "active") return fail(userNotActiveForManager(user));
      const lift = await store.lifts.findById(Number(input.liftId));
      if (!lift) return fail(liftNotFound());
      const site = await store.sites.findById(lift.siteId);
      if (lift.status !== "available") return fail(liftUnavailable(lift, site));
      const conflict = await describeConflict(date, lift, user.id, user.name);
      if (conflict) return fail(conflict);
      return insertReservation(ctx, op, { user, lift, site, date, note: note.note }, null, user.name);
    },
  };

  /** 使用者未啟用時給管理者的說明 */
  function userNotActiveForManager(user: User): RuleError {
    return { code: "user_not_active", message: `${user.name}${user.status === "pending" ? "尚未啟用" : "已停用"}，不能預約` };
  }

  /**
   * 在交易中建立預約並寫入操作紀錄：依上鎖順序鎖住廠區、自走車和使用者，再確認一次狀態。
   * disabledMessage 是使用者已不是已啟用時的說明（null 時用給管理者的說明）；who 是衝突訊息裡稱呼使用者的方式。
   */
  async function insertReservation(
    ctx: CommandContext,
    op: ResolvedOperator,
    input: { user: User; lift: Lift; site: Site | null; date: string; note: string },
    disabledMessage: string | null,
    who: string,
  ): Promise<CommandResult<Reservation>> {
    const { user, lift, site, date } = input;
    const userId = user.id;
    try {
      const outcome = await store.transaction(async (tx): Promise<Reservation | RuleError> => {
        // 依上鎖順序：廠區 → 自走車 → 使用者。上鎖計畫是交易外讀到的車子所在廠區（新增預約時外鍵檢查要鎖廠區）
        const plannedSite = await tx.sites.lock(lift.siteId);
        // 鎖住自走車再確認一次狀態：管理者可能剛好同時把這台車設成維修中或除役
        const current = await tx.lifts.lock(lift.id);
        if (!current) return liftNotFound();
        // 鎖住使用者再確認一次狀態：管理者可能剛好同時停用他（停用會連帶取消今天以後的預約）
        // 一般讀取放在所有鎖定讀取之後
        const me = await tx.users.lock(userId);
        // 計畫之後車子剛好換了廠區：以鎖住後讀到的為準，補鎖新廠區
        const currentSite = current.siteId === lift.siteId ? plannedSite : await tx.sites.lock(current.siteId);
        if (current.status !== "available") return liftUnavailable(current, currentSite);
        if (!me) return userNotFound();
        if (me.status !== "active") {
          return disabledMessage ? { code: "user_not_active", message: disabledMessage } : userNotActiveForManager(me);
        }
        // 記下預約當時的廠區（以鎖住後讀到的為準）：之後車子換廠區，這筆預約仍屬於原本的廠區
        const reservation = await tx.reservations.insert({
          date,
          liftId: lift.id,
          siteId: current.siteId,
          userId,
          createdAt: ctx.now,
          createdBy: ctx.actor,
          note: input.note,
        });
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "reservation.created",
          target: { type: "reservation", id: reservation.id },
          summary: { ...reservationSummary(reservation, current, currentSite, me), note: reservation.note },
        });
        return reservation;
      });
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome, notifications: [] };
    } catch (err) {
      if (!(err instanceof UniqueViolationError)) throw err;
      const raced = await describeConflict(date, lift, userId, who);
      if (raced) return fail(raced);
      // 對方的預約在這段期間又被取消了：仍依違反的約束回報
      return fail(err.field === "userDate" ? userHasReservation(date, null, false, who) : liftTaken(labelOf(lift, site), date, null));
    }
  }

  /**
   * 在交易內依上鎖順序鎖住預約的車、使用者和預約本身，再確認仍然有效（和 expectedLiftId 有給時車子沒變），
   * 才取消並寫入操作紀錄。使用者取消、管理者取消共用；鎖住同一筆預約，和管理者改派互斥。
   * before 是交易外讀到的預約，用來決定要鎖哪台車。
   * 回傳取消後的預約和取消當時的車、廠區（可能剛被改派，推播和操作紀錄以這個為準）。
   */
  async function cancelLocked(
    ctx: CommandContext,
    op: ResolvedOperator,
    user: User | null,
    before: Reservation,
    expectedLiftId?: number,
  ): Promise<{ cancelled: Reservation; lift: Lift | null; site: Site | null } | RuleError> {
    const reservationId = before.id;
    return store.transaction(async (tx) => {
      // 取消會改到含車和使用者的唯一索引，外鍵檢查要鎖車和使用者：先鎖住，順序是車 → 使用者 → 預約。
      // 上鎖計畫是交易外讀到的預約（before）
      const plannedLift = await tx.lifts.lock(before.liftId);
      await tx.users.lock(before.userId);
      const current = await tx.reservations.lock(reservationId);
      if (!current || current.status !== "active") return reservationNotActive();
      if (expectedLiftId !== undefined && current.liftId !== expectedLiftId) return reservationReassigned();
      // 計畫之後剛被改派到別台車：以鎖住後讀到的為準，補鎖那台車
      const lift = current.liftId === before.liftId ? plannedLift : await tx.lifts.lock(current.liftId);
      const site = await tx.sites.findById(current.siteId);
      const cancelled = await tx.reservations.cancel(reservationId, { at: ctx.now, by: ctx.actor });
      if (!cancelled) return reservationNotActive();
      await tx.auditLog.append({
        occurredAt: ctx.now,
        ...auditActor(op),
        action: "reservation.cancelled",
        target: { type: "reservation", id: cancelled.id },
        summary: reservationSummary(cancelled, lift, site, user),
      });
      return { cancelled, lift, site };
    });
  }

  const cancelCommands = {
    /**
     * 使用者取消自己的預約；只能在期限前取消。取消採軟刪除，預約仍然保留。
     * expectedLiftId 是使用者按下取消時看到的車：預約已被管理者改派到別台時不取消，回報 reservation_reassigned。
     */
    async cancelReservation(ctx: CommandContext, reservationId: number, expectedLiftId?: number): Promise<CommandResult<Reservation>> {
      if (ctx.actor.type !== "user") return fail({ code: "forbidden", message: "只有使用者可以取消自己的預約" });
      const actor = ctx.actor;
      // 交易外先讀一次，及早回報找不到、不是自己的、已取消、已過期限；
      // 交易內鎖住預約後再比對一次狀態和車子，和管理者改派、取消互斥
      const before = await store.reservations.findById(reservationId);
      if (!before) return fail(reservationNotFound());
      if (before.userId !== actor.userId) return fail({ code: "forbidden", message: "不能取消別人的預約" });
      if (before.status !== "active") return fail(reservationNotActive());
      if (!userCanCancel(ctx.now, before.date)) {
        return fail({ code: "cancel_deadline_passed", message: CANCEL_DEADLINE_MESSAGE });
      }
      const op = await resolveOperator(ctx);
      if ("code" in op) return fail(op);
      const user = await store.users.findById(before.userId);
      const outcome = await cancelLocked(ctx, op, user, before, expectedLiftId);
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome.cancelled, notifications: [] };
    },

    /**
     * 管理者取消任何人的預約：任何日期都可以（包括過去），不受取消期限限制。
     * 取消採軟刪除；推播給預約的使用者本人（取消的是自己的預約時不推播）。
     */
    async adminCancelReservation(ctx: CommandContext, reservationId: number): Promise<CommandResult<Reservation>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      // 和 cancelReservation 一樣：交易外先讀以及早回報，交易內鎖住預約再確認一次，和改派、使用者取消互斥
      const before = await store.reservations.findById(reservationId);
      if (!before) return fail(reservationNotFound());
      if (before.status !== "active") return fail(reservationNotActive());
      const user = await store.users.findById(before.userId);
      const outcome = await cancelLocked(ctx, op, user, before);
      if ("code" in outcome) return fail(outcome);
      const { cancelled, lift, site } = outcome;
      const notifications = lift ? managerCancelNotifications(cancelled, lift, site, op.userId) : [];
      return { ok: true, value: cancelled, notifications };
    },

    /**
     * 管理者把預約改派到同一天的另一台自走車：任何日期都可以（包括過去）。
     * 新的車要可預約（不在維修中或已除役），那天也還沒有人預約；預約記下新車所在的廠區。
     * 推播給預約的使用者本人，寫出新的車號（改派的是自己的預約時不推播）。
     */
    async reassignReservation(ctx: CommandContext, reservationId: number, liftId: number): Promise<CommandResult<Reservation>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      // 交易外先讀以及早回報；交易內鎖住預約再確認一次狀態和原本的車，和使用者取消、管理者取消互斥。
      // 新車那天有沒有人預約，由唯一性約束把關
      const before = await store.reservations.findById(reservationId);
      if (!before) return fail(reservationNotFound());
      if (before.status !== "active") return fail(reservationNotActive());
      const [fromLift, fromSite, user, target] = await Promise.all([
        store.lifts.findById(before.liftId),
        store.sites.findById(before.siteId),
        store.users.findById(before.userId),
        store.lifts.findById(Number(liftId)),
      ]);
      if (!target) return fail(liftNotFound());
      const targetSite = await store.sites.findById(target.siteId);
      if (target.id === before.liftId) return fail(reassignSameLift(target, targetSite));
      if (target.status !== "available") return fail(liftUnavailable(target, targetSite));
      const outcome = await (async (): Promise<
        { reservation: Reservation; lift: Lift; site: Site | null; previous: { lift: Lift | null; site: Site | null } } | RuleError
      > => {
        try {
          return await store.transaction(async (tx) => {
            // 依上鎖順序：新車的廠區 → 新車 → 預約；鎖定讀取都在任何一般讀取之前，
            // MariaDB 的 snapshot isolation 不會因並發修改報錯。
            // 上鎖計畫是交易外讀到的新車所在廠區（改派會改預約的廠區，外鍵檢查要鎖廠區）
            const plannedSite = await tx.sites.lock(target.siteId);
            // 鎖住新的車再確認一次狀態：管理者可能剛好同時把它設成維修中或除役
            const current = await tx.lifts.lock(target.id);
            if (!current) return liftNotFound();
            const reservation = await tx.reservations.lock(reservationId);
            if (!reservation || reservation.status !== "active") return reservationNotActive();
            // 計畫之後新車剛好換了廠區：以鎖住後讀到的為準，補鎖新廠區
            const site = current.siteId === target.siteId ? plannedSite : await tx.sites.lock(current.siteId);
            if (reservation.liftId === current.id) return reassignSameLift(current, site);
            if (current.status !== "available") return liftUnavailable(current, site);
            // 交易外讀到之後可能剛被別人改派過：原本的車以鎖住後的預約為準
            const [prevLift, prevSite] =
              reservation.liftId === before.liftId
                ? [fromLift, fromSite]
                : await Promise.all([tx.lifts.findById(reservation.liftId), tx.sites.findById(reservation.siteId)]);
            const after = await tx.reservations.reassign(reservationId, { liftId: current.id, siteId: current.siteId });
            if (!after) return reservationNotActive();
            const beforeSummary = {
              liftId: reservation.liftId,
              liftCode: prevLift?.code ?? "",
              siteId: reservation.siteId,
              siteName: prevSite?.name ?? "",
            };
            const to = { liftId: current.id, liftCode: current.code, siteId: current.siteId, siteName: site?.name ?? "" };
            await tx.auditLog.append({
              occurredAt: ctx.now,
              ...auditActor(op),
              action: "reservation.reassigned",
              target: { type: "reservation", id: after.id },
              summary: { ...reservationSummary(after, current, site, user), before: beforeSummary, after: to },
            });
            return { reservation: after, lift: current, site, previous: { lift: prevLift, site: prevSite } };
          });
        } catch (err) {
          if (!(err instanceof UniqueViolationError)) throw err;
          const holder = (await store.reservations.listActive({ from: before.date, to: before.date })).find(
            (r) => r.liftId === target.id,
          );
          return liftTaken(labelOf(target, targetSite), before.date, holder ? await store.users.findById(holder.userId) : null);
        }
      })();
      if ("code" in outcome) return fail(outcome);
      const { previous } = outcome;
      const notifications = previous.lift
        ? reassignNotifications(outcome.reservation, { lift: previous.lift, site: previous.site }, { lift: outcome.lift, site: outcome.site }, op.userId)
        : [];
      return { ok: true, value: outcome.reservation, notifications };
    },
  };

  const repairCommands = {
    /**
     * 已啟用的使用者回報某台自走車故障；故障描述必填。待啟用、已停用的人不能報修，已除役的車也不能報修。
     * 報修不會改變自走車的狀態（不會設成維修中，也不會取消預約），只記下報修當時的廠區並寫入操作紀錄。
     */
    async reportRepair(ctx: CommandContext, input: ReportRepairInput): Promise<CommandResult<RepairReport>> {
      if (ctx.actor.type !== "user") return fail(forbidden("只有使用者可以報修"));
      const userId = ctx.actor.userId;
      const description = input.description.trim();
      if (!description) return fail(invalid("故障描述不能空白"));
      if ([...description].length > REPAIR_TEXT_MAX_LENGTH) {
        return fail(invalid(`故障描述最多 ${REPAIR_TEXT_MAX_LENGTH} 個字`));
      }
      const op = await resolveOperator(ctx);
      if ("code" in op) return fail(op);
      const user = await store.users.findById(userId);
      if (!user) return fail(userNotFound());
      if (user.status === "pending") {
        return fail({ code: "user_not_active", message: "尚未啟用，請等管理者啟用後再報修" });
      }
      if (user.status === "disabled") {
        return fail({ code: "user_not_active", message: "你的帳號已停用，如有需要請聯絡管理者" });
      }
      const outcome = await store.transaction(async (tx): Promise<RepairReport | RuleError> => {
        const lift = await tx.lifts.findById(input.liftId);
        if (!lift) return liftNotFound();
        const site = await tx.sites.findById(lift.siteId);
        if (lift.status === "retired") {
          return { code: "lift_retired", message: `自走車 ${labelOf(lift, site)} 已除役，不能報修` };
        }
        const report = await tx.repairReports.insert({
          liftId: lift.id,
          siteId: lift.siteId,
          reporterId: userId,
          description,
          createdAt: ctx.now,
        });
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "repair.reported",
          target: { type: "repair", id: report.id },
          summary: {
            liftId: lift.id,
            liftCode: lift.code,
            siteId: lift.siteId,
            siteName: site?.name ?? "",
            userId,
            userName: user.name,
            description,
          },
        });
        return report;
      });
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome, notifications: [] };
    },

    /**
     * 管理者把待處理的報修標記為已處理，可以填處理說明。不推播給報修的人，也不改變自走車的狀態。
     */
    async resolveRepair(ctx: CommandContext, repairId: number, input: ResolveRepairInput): Promise<CommandResult<RepairReport>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const resolution = input.resolution.trim();
      if ([...resolution].length > REPAIR_TEXT_MAX_LENGTH) {
        return fail(invalid(`處理說明最多 ${REPAIR_TEXT_MAX_LENGTH} 個字`));
      }
      // 報修的內容建立後不會改變，可以在交易外先讀；狀態的並發由 resolve 的條件把關
      const before = await store.repairReports.findById(repairId);
      if (!before) return fail(repairNotFound());
      if (before.status !== "open") return fail(repairAlreadyResolved());
      const [lift, site] = await Promise.all([store.lifts.findById(before.liftId), store.sites.findById(before.siteId)]);
      const resolved = await store.transaction(async (tx) => {
        const after = await tx.repairReports.resolve(repairId, { at: ctx.now, by: ctx.actor, resolution });
        if (!after) return null;
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "repair.resolved",
          target: { type: "repair", id: repairId },
          summary: {
            liftId: after.liftId,
            liftCode: lift?.code ?? "",
            siteId: after.siteId,
            siteName: site?.name ?? "",
            before: before.status,
            after: after.status,
            resolution,
          },
        });
        return after;
      });
      if (!resolved) return fail(repairAlreadyResolved());
      return { ok: true, value: resolved, notifications: [] };
    },
  };

  /** 顯示操作紀錄用的目前資料（使用者、自走車、廠區目前的名字） */
  async function auditLookups(): Promise<AuditLookups> {
    const [users, lifts, sites] = await Promise.all([store.users.list(), store.lifts.list(), store.sites.list()]);
    return {
      users: new Map(users.map((u) => [u.id, u])),
      lifts: new Map(lifts.map((l) => [l.id, l])),
      sites: new Map(sites.map((x) => [x.id, x])),
    };
  }

  /** 報修清單：附上自走車、報修當時的廠區、報修人和處理人目前的名字 */
  async function repairViews(reports: RepairReport[]): Promise<RepairReportView[]> {
    if (reports.length === 0) return [];
    const [lifts, sites, users] = await Promise.all([store.lifts.list(), store.sites.list(), store.users.list()]);
    const liftsById = new Map(lifts.map((l) => [l.id, l]));
    const sitesById = new Map(sites.map((s) => [s.id, s]));
    const usersById = new Map(users.map((u) => [u.id, u]));
    const nameOf = (actor: Actor | null): string | null => {
      if (!actor) return null;
      if (actor.type === "admin") return ACTOR_ROLE_LABEL.system_admin;
      return usersById.get(actor.userId)?.name ?? "";
    };
    return reports.flatMap((report) => {
      const lift = liftsById.get(report.liftId);
      const site = sitesById.get(report.siteId);
      if (!lift || !site) return [];
      return [
        {
          ...report,
          lift,
          site,
          reporterName: usersById.get(report.reporterId)?.name ?? "",
          resolverName: nameOf(report.resolvedBy),
        },
      ];
    });
  }

  /**
   * 使用者預約前的檢查：日期在可預約範圍內、使用者已啟用、自走車可預約、那天沒有衝突。
   * 預約指令和「先問備註、再建立預約」的聊天室流程共用；真正建立時仍會在交易裡再確認一次。
   */
  async function precheckReserve(
    ctx: CommandContext,
    input: Pick<ReserveInput, "liftId" | "date">,
  ): Promise<{ op: ResolvedOperator; userId: number; user: User; lift: Lift; site: Site | null } | RuleError> {
    if (ctx.actor.type !== "user") return { code: "forbidden", message: "只有使用者可以替自己預約" };
    const userId = ctx.actor.userId;
    const { date } = input;
    const badDate = checkUserReservableDate(ctx.now, date);
    if (badDate) return badDate;
    const op = await resolveOperator(ctx);
    if ("code" in op) return op;
    const user = await store.users.findById(userId);
    if (!user) return userNotFound();
    if (user.status === "pending") return { code: "user_not_active", message: "尚未啟用，請等管理者啟用後再預約" };
    if (user.status === "disabled") return { code: "user_not_active", message: USER_DISABLED_MESSAGE };
    const lift = await store.lifts.findById(input.liftId);
    if (!lift) return liftNotFound();
    const site = await store.sites.findById(lift.siteId);
    if (lift.status !== "available") return liftUnavailable(lift, site);
    // 先查一次給出清楚的原因；並發時仍由儲存的唯一性約束把關
    const conflict = await describeConflict(date, lift, userId);
    if (conflict) return conflict;
    return { op, userId, user, lift, site };
  }

  /**
   * 同一天這台車或這個人已有有效預約時，回傳說明原因的錯誤。
   * who 是訊息裡稱呼這個人的方式：使用者自己預約時是「你」，管理者補登時是他的名字。
   */
  async function describeConflict(date: string, lift: Lift, userId: number, who = "你"): Promise<RuleError | null> {
    const sameDay = await store.reservations.listActive({ from: date, to: date });
    const liftHeld = sameDay.find((r) => r.liftId === lift.id);
    if (liftHeld) {
      const label = labelOf(lift, await store.sites.findById(lift.siteId));
      if (liftHeld.userId === userId) return userHasReservation(date, label, true, who);
      return liftTaken(label, date, await store.users.findById(liftHeld.userId));
    }
    const mine = sameDay.find((r) => r.userId === userId);
    if (mine) {
      // 已經預約的那一台，以預約當時的廠區稱呼
      const [held, site] = await Promise.all([store.lifts.findById(mine.liftId), store.sites.findById(mine.siteId)]);
      return userHasReservation(date, held ? labelOf(held, site) : null, false, who);
    }
    return null;
  }

  /**
   * from 到 to（含）的車況：每台未除役的自走車，每一天的狀態與預約人。
   * 依廠區名稱、再依編號排序；給了 siteId 時只列出那個廠區的車。
   */
  async function liftDays(
    from: string,
    to: string,
    siteId?: number,
  ): Promise<{ dates: string[]; rows: { lift: Lift; site: Site; days: LiftDay[] }[] }> {
    const [sites, lifts, reservations, users] = await Promise.all([
      store.sites.list(),
      store.lifts.list(),
      store.reservations.listActive({ from, to }),
      store.users.list(),
    ]);
    const byUserId = new Map(users.map((u) => [u.id, u]));
    const siteOrder = new Map(sites.map((s, i) => [s.id, i]));
    const sitesById = new Map(sites.map((s) => [s.id, s]));
    const held = new Map(reservations.map((r) => [`${r.liftId}:${r.date}`, r]));
    const dates: string[] = [];
    for (let d = from; d <= to; d = addDaysToDate(d, 1)) dates.push(d);
    const rows = lifts
      .filter((lift) => lift.status !== "retired" && (siteId === undefined || lift.siteId === siteId))
      .flatMap((lift) => {
        const site = sitesById.get(lift.siteId);
        return site ? [{ lift, site }] : [];
      })
      // list() 已經依編號排序，穩定排序後同一廠區內仍維持編號順序
      .sort((a, b) => (siteOrder.get(a.site.id) ?? 0) - (siteOrder.get(b.site.id) ?? 0))
      .map(({ lift, site }) => ({
        lift,
        site,
        days: dates.map((date): LiftDay => {
          const r = held.get(`${lift.id}:${date}`);
          // 預約人的名字、電話和工種一律帶出使用者目前的資料，不存在預約上
          const holder = r ? byUserId.get(r.userId) : undefined;
          const reservation: ReservationView | null = r
            ? { ...r, userName: holder?.name ?? "", userPhone: holder?.phone ?? null, userTrade: holder?.trade ?? null }
            : null;
          const state: LiftDayState = lift.status === "maintenance" ? "maintenance" : r ? "reserved" : "available";
          return { lift, site, state, reservation };
        }),
      }));
    return { dates, rows };
  }

  const auditCommands = {
    /**
     * 下載 CSV：依操作紀錄頁的篩選條件，回傳符合的全部紀錄（不受 AUDIT_LOG_PAGE_SIZE 限制），由新到舊；
     * 不放電話等個人資料。同時寫一筆「匯出操作紀錄」，記下實際套用的篩選條件和筆數（這筆不在這次匯出的內容裡）。
     * 權限同操作紀錄頁：管理者、最高管理者、系統管理員，而且只能在平台上。
     */
    async exportAuditLog(ctx: CommandContext, query: AuditLogQuery): Promise<CommandResult<AuditEntryView[]>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const { filter, applied } = auditFilterOf(query);
      const [entries, lookups] = await Promise.all([store.auditLog.list(filter), auditLookups()]);
      // 篩選條件放在 filter 底下，這筆紀錄才不會被當成和那台車、那個廠區、那位使用者有關
      await store.auditLog.append({
        occurredAt: ctx.now,
        ...auditActor(op),
        action: "audit_log.exported",
        target: { type: "audit_log", id: 0 },
        summary: { filter: applied, count: entries.length },
      });
      return { ok: true, value: entries.map((e) => describeAuditEntry(e, lookups, { withPhone: false })), notifications: [] };
    },
  };

  const queries = {
    /** 某一天每台未除役自走車的車況，依廠區名稱、再依編號排序；可以只看某個廠區 */
    async dayStatus(date: string, filter: { siteId?: number } = {}): Promise<LiftDay[]> {
      const { rows } = await liftDays(date, date, filter.siteId);
      return rows.map((r) => r.days[0]);
    },

    /** 車況表：自走車 × 台灣時間的今天起 14 天，依廠區分組；可以只看某個廠區 */
    async board(now: Date, filter: { siteId?: number } = {}): Promise<Board> {
      const { from, to } = reservationWindow(now);
      const { dates, rows } = await liftDays(from, to, filter.siteId);
      return {
        dates,
        rows: rows.map(({ lift, site, days }) => ({
          lift,
          site,
          cells: days.map((d, i) => ({ date: dates[i], state: d.state, reservation: d.reservation })),
        })),
      };
    },

    /**
     * 我的預約：某位使用者台灣時間今天以後的有效預約，依日期排序。
     * 廠區是預約當時的廠區，不是車子現在所在的廠區。
     */
    async myReservations(userId: number, now: Date): Promise<MyReservation[]> {
      const [reservations, lifts, sites] = await Promise.all([
        store.reservations.listActiveForUser(userId, taipeiDate(now)),
        store.lifts.list(),
        store.sites.list(),
      ]);
      const liftsById = new Map(lifts.map((l) => [l.id, l]));
      const sitesById = new Map(sites.map((s) => [s.id, s]));
      return reservations.flatMap((reservation) => {
        const lift = liftsById.get(reservation.liftId);
        const site = sitesById.get(reservation.siteId);
        return lift && site ? [{ reservation, lift, site, cancellable: userCanCancel(now, reservation.date) }] : [];
      });
    },

    /**
     * 使用者現在能不能預約這台車的這一天；可以時回傳 null，不行時回傳原因。
     * 給聊天室在問「要加備註嗎？」之前先擋下注定失敗的預約；不會建立預約。
     */
    async checkReserve(ctx: CommandContext, input: Pick<ReserveInput, "liftId" | "date">): Promise<RuleError | null> {
      const checked = await precheckReserve(ctx, input);
      return "code" in checked ? checked : null;
    },

    /** 某一天可以預約的自走車：沒有被預約，也不在維修中或已除役；可以只看某個廠區 */
    async availableLifts(date: string, filter: { siteId?: number } = {}): Promise<Lift[]> {
      return (await queries.dayStatus(date, filter)).filter((d) => d.state === "available").map((d) => d.lift);
    },

    /** 依名稱排序；包含已停用的廠區 */
    async listSites(): Promise<Site[]> {
      return store.sites.list();
    },

    async findSite(id: number): Promise<Site | null> {
      return store.sites.findById(id);
    },

    /** 依 id 排序；可以依狀態篩選 */
    async listUsers(filter: { status?: UserStatus } = {}): Promise<User[]> {
      const users = await store.users.list();
      return filter.status ? users.filter((u) => u.status === filter.status) : users;
    },

    async countUsersByStatus(): Promise<Record<UserStatus, number>> {
      const counts: Record<UserStatus, number> = { pending: 0, active: 0, disabled: 0 };
      for (const user of await store.users.list()) counts[user.status]++;
      return counts;
    },

    /**
     * 每位使用者的預約天數（只列出有有效預約的人）：本月（台灣時間）和累計，已取消的預約不計入。
     * 本月是預約日期落在台灣時間本月 1 日到月底的天數，包含本月還沒到的日期。
     */
    async reservationDayCounts(now: Date): Promise<Record<number, ReservationDayCount>> {
      const month = taipeiDate(now).slice(0, 7);
      const counts: Record<number, ReservationDayCount> = {};
      for (const r of await store.reservations.listActive({ from: FIRST_DATE, to: LAST_DATE })) {
        const c = (counts[r.userId] ??= { thisMonth: 0, total: 0 });
        c.total++;
        if (r.date.startsWith(month)) c.thisMonth++;
      }
      return counts;
    },

    async findUser(id: number): Promise<User | null> {
      return store.users.findById(id);
    },

    async findUserByLineUserId(lineUserId: string): Promise<User | null> {
      return store.users.findByLineUserId(lineUserId);
    },

    /** 首次加入還沒填完的資料；沒有時回傳 null */
    async findRegistrationDraft(lineUserId: string): Promise<RegistrationDraft | null> {
      return store.registrationDrafts.findByLineUserId(lineUserId);
    },

    async listLifts(): Promise<Lift[]> {
      return store.lifts.list();
    },

    /**
     * 每台自走車台灣時間今天以後的有效預約筆數（只列出有預約的車）。
     * 管理者把車設成維修中或除役之前，先知道會取消幾筆。
     */
    async upcomingReservationCounts(now: Date): Promise<Record<number, number>> {
      const reservations = await store.reservations.listActive({ from: taipeiDate(now), to: LAST_DATE });
      const counts: Record<number, number> = {};
      for (const r of reservations) counts[r.liftId] = (counts[r.liftId] ?? 0) + 1;
      return counts;
    },

    async findLift(id: number): Promise<Lift | null> {
      return store.lifts.findById(id);
    },

    /** 報修清單：可以依狀態、報修當時的廠區篩選；依報修時間由新到舊 */
    async listRepairs(filter: { status?: RepairStatus; siteId?: number } = {}): Promise<RepairReportView[]> {
      return repairViews(await store.repairReports.list(filter));
    },

    /** 待處理報修的件數（導覽列顯示） */
    async countOpenRepairs(): Promise<number> {
      return (await store.repairReports.list({ status: "open" })).length;
    },

    /** 每台有待處理報修的自走車的待處理件數（只列出有報修的車）；車況表和 LINE 車況卡片用來標示 */
    async openRepairCounts(): Promise<Record<number, number>> {
      const counts: Record<number, number> = {};
      for (const r of await store.repairReports.list({ status: "open" })) counts[r.liftId] = (counts[r.liftId] ?? 0) + 1;
      return counts;
    },

    /**
     * 預約管理頁：依日期範圍、預約當時的廠區、自走車、使用者篩選，包含已取消的預約；
     * 依日期、再依 id 排序，最多 RESERVATION_LIST_PAGE_SIZE 筆，符合的預約比這更多時 truncated 為 true。
     * 格式不對的日期忽略。使用者、自走車、廠區顯示目前的名字。
     */
    async reservationList(query: ReservationListQuery = {}): Promise<{ rows: ReservationListItem[]; truncated: boolean }> {
      const { from, to, ...rest } = query;
      const filter: ReservationFilter = { ...rest, limit: RESERVATION_LIST_PAGE_SIZE + 1 };
      if (from !== undefined && isDateString(from)) filter.from = from;
      if (to !== undefined && isDateString(to)) filter.to = to;
      const [reservations, lifts, sites, users] = await Promise.all([
        store.reservations.list(filter),
        store.lifts.list(),
        store.sites.list(),
        store.users.list(),
      ]);
      const liftsById = new Map(lifts.map((l) => [l.id, l]));
      const sitesById = new Map(sites.map((x) => [x.id, x]));
      const usersById = new Map(users.map((u) => [u.id, u]));
      const nameOf = (actor: Actor): string =>
        actor.type === "admin" ? ACTOR_ROLE_LABEL.system_admin : (usersById.get(actor.userId)?.name ?? "");
      const rows = reservations.slice(0, RESERVATION_LIST_PAGE_SIZE).flatMap((reservation): ReservationListItem[] => {
        const lift = liftsById.get(reservation.liftId);
        const site = sitesById.get(reservation.siteId);
        if (!lift || !site) return [];
        return [
          {
            reservation,
            lift,
            site,
            userName: usersById.get(reservation.userId)?.name ?? "",
            createdByName: nameOf(reservation.createdBy),
            cancelledByName: reservation.cancelledBy ? nameOf(reservation.cancelledBy) : null,
          },
        ];
      });
      return { rows, truncated: reservations.length > RESERVATION_LIST_PAGE_SIZE };
    },

    /** 操作紀錄原始資料；依發生時間由新到舊。篩選條件見 AuditFilter */
    async listAuditLog(filter: AuditFilter = {}): Promise<AuditEntry[]> {
      return store.auditLog.list(filter);
    },

    /**
     * 平台的操作紀錄頁：依條件篩選，依發生時間由新到舊，最多 AUDIT_LOG_PAGE_SIZE 筆；
     * 符合的紀錄比這更多時 truncated 為 true。日期範圍是台灣時間的日期（含頭尾），格式不對的日期忽略。
     * 使用者、自走車、廠區顯示目前的名字。
     */
    async auditLogPage(query: AuditLogQuery = {}): Promise<{ rows: AuditEntryView[]; truncated: boolean }> {
      const filter: AuditFilter = { ...auditFilterOf(query).filter, limit: AUDIT_LOG_PAGE_SIZE + 1 };
      const [entries, lookups] = await Promise.all([store.auditLog.list(filter), auditLookups()]);
      return {
        rows: entries.slice(0, AUDIT_LOG_PAGE_SIZE).map((e) => describeAuditEntry(e, lookups)),
        truncated: entries.length > AUDIT_LOG_PAGE_SIZE,
      };
    },

    /**
     * 自走車詳細頁的時間軸：這台車的操作紀錄（範圍同操作紀錄的自走車篩選：對這台車的操作，以及這台車的預約和報修）。
     * 預設從台灣時間今天往前 LIFT_TIMELINE_MONTHS 個月起；since 格式不對或在今天之後時用預設值。
     * 「看更早」再往前 LIFT_TIMELINE_MONTHS 個月；那段期間沒有紀錄時，直接往前到下一筆紀錄的那一天。
     */
    async liftTimeline(liftId: number, query: { now: Date; since?: string }): Promise<LiftTimeline> {
      const today = taipeiDate(query.now);
      const since =
        query.since !== undefined && isDateString(query.since) && query.since <= today
          ? query.since
          : addMonthsToDate(today, -LIFT_TIMELINE_MONTHS);
      const start = taipeiDayStart(since);
      const [entries, [older], lookups] = await Promise.all([
        store.auditLog.list({ liftId, since: start }),
        store.auditLog.list({ liftId, until: start, limit: 1 }),
        auditLookups(),
      ]);
      let earlier: string | null = null;
      if (older) {
        const back = addMonthsToDate(since, -LIFT_TIMELINE_MONTHS);
        const olderDate = taipeiDate(older.occurredAt);
        earlier = olderDate < back ? olderDate : back;
      }
      return { rows: entries.map((e) => describeAuditEntry(e, lookups)), since, earlier };
    },

    /**
     * 操作者目前的角色、狀態與操作管道，給平台決定要顯示哪些功能（權限判斷用 permissions.ts）。
     * 找不到使用者時回傳 null。
     */
    async operator(ctx: Pick<CommandContext, "actor" | "channel">): Promise<Operator | null> {
      const op = await resolveOperator({ ...ctx, now: new Date(0) });
      if ("code" in op) return null;
      const { actor: _actor, ...rest } = op;
      return rest;
    },
  };

  return { commands: { ...siteCommands, ...commands, ...userCommands, ...adminUserCommands, ...reservationCommands, ...cancelCommands, ...repairCommands, ...auditCommands }, queries };
}

export type ReservationRules = ReturnType<typeof createReservationRules>;
