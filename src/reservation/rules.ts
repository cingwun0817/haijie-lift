import {
  addDaysToDate,
  addMonthsToDate,
  formatDatesLabel,
  formatMonthLabel,
  formatRangeLabel,
  isDateString,
  isMonthString,
  previousMonth,
  taipeiDate,
  taipeiDayStart,
  taipeiMonth,
} from "@/lib/taipei-time";
import { originWithoutEntry, reassignmentHistory } from "./reassignments";
import { describeAuditEntry, describeReassignment, type AuditEntryView, type AuditLookups } from "./audit-view";
import { datesOf, dayCount } from "./reservation-days";
import { can, canAssignRole, canManageUser, isRole, type Operator, type Permission } from "./permissions";
import { reserveNotificationDecision } from "./reserve-notification";
import { normalizeLiftNumber } from "./lift-number";
import { normalizePhone, PHONE_FORMAT_MESSAGE } from "./phone";
import { UniqueViolationError, type NewAuditEntry, type ReservationLift, type Store } from "./store";
import {
  ACTOR_ROLE_LABEL,
  isTrade,
  LIFT_NUMBER_MAX_LENGTH,
  LIFT_STATUS_LABEL,
  SITE_NAME_MAX_LENGTH,
  USER_NAME_MAX_LENGTH,
  type Actor,
  compareNatural,
  liftSerialLabel,
  siteHasLiftsMessage,
  type AuditEntry,
  type AuditFilter,
  type Board,
  type BoardCellState,
  type BoardRow,
  type CommandContext,
  type CommandResult,
  type DateRange,
  type DayCancelReason,
  type Lift,
  type LiftDay,
  type LiftCancelCause,
  type LiftDayState,
  type LiftStatus,
  type Notification,
  type NotificationRecordTarget,
  type OutstandingFineCounts,
  type MyReservation,
  type NotifiedLift,
  type RegistrationDraft,
  REPAIR_TEXT_MAX_LENGTH,
  SITE_LIFT_LIMIT,
  RESERVATION_NOTE_MAX_LENGTH,
  type RepairReport,
  type RepairReportView,
  type RepairStatus,
  type RangeAvailableLift,
  RESERVATION_MAX_DAYS,
  type Reservation,
  type ReservationDay,
  type ReservationFilter,
  type ReservationListItem,
  type ReservationNotification,
  type ReservationView,
  type Role,
  type RuleError,
  type Trade,
  type Site,
  UNCHARGED_LOOKBACK_DAYS,
  UNCHARGED_MONTHLY_LIMIT,
  UNCHARGED_REVOKE_REASON_MAX_LENGTH,
  UNCHARGED_FINE_TEXT_MAX_LENGTH,
  type UnchargedFine,
  type UnchargedFineView,
  type UnchargedMonthReport,
  type UnchargedViolationView,
  type UnchargedViolation,
  type UserUnchargedMonth,
  type User,
  type ReservationDayCount,
  type UserDisableOutcome,
  type UserStatus,
} from "./types";

/**
 * 自走車在畫面上的順序：依廠區的順序（sites 照 store.sites.list() 的名稱順序）、同廠區內依出廠序號自然排序，序號相同時依新增順序。
 * 車況、車況表和自走車列表共用；廠區分開傳，因為車況表舊廠區的列用的是那一列的廠區，不是車子現在的廠區
 */
function bySiteAndSerial(sites: readonly Pick<Site, "id">[]) {
  const order = new Map(sites.map((s, i) => [s.id, i]));
  return (siteA: number, a: Pick<Lift, "id" | "serialNumber">, siteB: number, b: Pick<Lift, "id" | "serialNumber">): number =>
    (order.get(siteA) ?? 0) - (order.get(siteB) ?? 0) || compareNatural(a.serialNumber, b.serialNumber) || a.id - b.id;
}

function fail(error: RuleError): { ok: false; error: RuleError } {
  return { ok: false, error };
}

/** 同一廠區已經有未除役的車用這個出廠序號（已除役的車和別的廠區的車不算） */
function liftSerialTaken(site: Site, serialNumber: string): RuleError {
  return { code: "lift_serial_taken", message: `${site.name}已經有出廠序號「${serialNumber}」的自走車` };
}

/** 同一廠區已經有這個車號（包括已除役的車）；holder 是目前用這個車號的車 */
function liftCodeTaken(site: Site, code: string, holder: Lift | null): RuleError {
  const retired = holder?.status === "retired" ? `（${LIFT_STATUS_LABEL.retired}）` : "";
  return { code: "lift_code_taken", message: `${site.name}已經有車號「${code}」的自走車${retired}` };
}

/** 出廠序號：整理（見 normalizeLiftNumber）後必填，最長 LIFT_NUMBER_MAX_LENGTH 個字 */
function validateSerialNumber(raw: string): { ok: true; serialNumber: string } | { ok: false; error: RuleError } {
  const serialNumber = normalizeLiftNumber(raw);
  if (!serialNumber) return fail(invalid("出廠序號不能空白"));
  if ([...serialNumber].length > LIFT_NUMBER_MAX_LENGTH) return fail(invalid(`出廠序號最多 ${LIFT_NUMBER_MAX_LENGTH} 個字`));
  return { ok: true, serialNumber };
}

/** 車號：和出廠序號用同樣的方式整理；空白表示還沒有車號（進場檢查中），是 null。最長 LIFT_NUMBER_MAX_LENGTH 個字 */
function validateLiftCode(raw: string | undefined): { ok: true; code: string | null } | { ok: false; error: RuleError } {
  const code = normalizeLiftNumber(raw ?? "");
  if ([...code].length > LIFT_NUMBER_MAX_LENGTH) return fail(invalid(`車號最多 ${LIFT_NUMBER_MAX_LENGTH} 個字`));
  return { ok: true, code: code || null };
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

/** 「廠區＋出廠序號」；找不到廠區時只顯示出廠序號 */
function labelOf(lift: Lift, site: Site | null): string {
  return liftSerialLabel(site?.name ?? "", lift.serialNumber);
}

/** 已除役的車不能做的事；rule 例如「不能換廠區」 */
function liftRetired(lift: Lift, site: Site | null, rule: string): RuleError {
  return { code: "lift_retired", message: `自走車 ${labelOf(lift, site)} ${LIFT_STATUS_LABEL.retired}，${rule}` };
}

function liftUnavailable(lift: Lift, site: Site | null): RuleError {
  return { code: "lift_unavailable", message: `自走車 ${labelOf(lift, site)} ${LIFT_STATUS_LABEL[lift.status]}，不能預約` };
}

/** 進場檢查中（還沒有車號）的車不能被預約，也不能被改派過去 */
function liftPendingCheck(lift: Lift, site: Site | null): RuleError {
  return { code: "lift_unavailable", message: `自走車 ${labelOf(lift, site)} 還沒有車號，進場檢查完才能預約` };
}

/** 一筆預約記下的自走車（拆段留在原本的車上時沿用） */
function reservationLiftOf(r: Reservation): ReservationLift {
  return { liftId: r.liftId, siteId: r.siteId, liftCode: r.liftCode, liftSerialNumber: r.liftSerialNumber };
}

/** 自走車在這些日子已被別人預約；holders 只有一位時寫出他的名字 */
function liftTakenOn(label: string, dates: string[], holders: (User | null)[]): RuleError {
  const named = holders.filter((u): u is User => u !== null);
  const by = holders.length === 1 && named.length === 1 ? `已被${named[0].name}預約` : "已被預約";
  return {
    code: "lift_taken",
    message: `自走車 ${label} 在 ${formatDatesLabel(dates)}${by}，請改選別台或換日期`,
    blockedDates: [...new Set(dates)].sort(),
  };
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
  "lifts.correct_serial": "只有最高管理者可以修正出廠序號",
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

/** 使用者的開始日最遠可以選到今天起幾天後 */
export const USER_START_WINDOW_DAYS = 30;

/** 車況表一段顯示幾天；「上一段／下一段」每次翻這麼多天 */
export const BOARD_PAGE_DAYS = 14;

/** 車況表的開始日最晚是哪一天：使用者能預約到的最遠日子（今天 + USER_START_WINDOW_DAYS + RESERVATION_MAX_DAYS - 1 天） */
export function boardLastStart(now: Date): string {
  return addDaysToDate(taipeiDate(now), USER_START_WINDOW_DAYS + RESERVATION_MAX_DAYS - 1);
}

/**
 * 車況表某一段的期間：從 startDate 起 BOARD_PAGE_DAYS 天（含頭尾），可以是過去的日子，沒有最早的限制。
 * 沒有給或不是有效日期時從台灣時間的今天起；晚於 boardLastStart 時當作那一天。
 */
export function boardWindow(now: Date, startDate?: string): DateRange {
  const last = boardLastStart(now);
  const wanted = startDate !== undefined && isDateString(startDate) ? startDate : taipeiDate(now);
  const from = wanted > last ? last : wanted;
  return { from, to: addDaysToDate(from, BOARD_PAGE_DAYS - 1) };
}

/**
 * 車況表現在廠區那一列的一格的狀態。今天和之後照車子目前的狀態（和 dayStatus 相同）；過去的日子不看車子現在是不是維修中或進場檢查中：
 * 有預約就是 reserved（預約記在別的廠區時是 reserved_elsewhere），沒有預約時依現在能不能補登分成 available 和 empty。
 */
function boardCellState({ lift, site, state, reservation }: LiftDay, past: boolean): BoardCellState {
  if (!past) return state;
  if (reservation) return reservation.siteId === site.id ? "reserved" : "reserved_elsewhere";
  // 補登的規則看車子現在的狀態，和日期無關（見 adminReserve）
  return lift.status === "available" && lift.code !== null ? "available" : "empty";
}

/** 車況表的一列，預約還沒有附上 LINE 通知和改派經過 */
type BoardRowDraft = Omit<BoardRow, "cells"> & { cells: { state: BoardCellState; reservation: ReservationView | null; elsewhereSiteName: string | null }[] };

/**
 * 一台車在車況表上的列：未除役的車在現在的廠區一列，過去的日子（pastDays 天，從這一段的第一天算起）有預約記在別的廠區時，每個舊廠區再各一列。
 * 已除役的車沒有現在廠區的列，過去的日子有預約時才列出，每個當時的廠區各一列（包括除役時所在的廠區）。
 * 舊廠區和已除役的列只有記在那裡的預約，其餘都是不能補登的空格（補登會記到現在的廠區）；車號用這一段裡最近一筆預約的。
 */
function boardRowsOf(
  { lift, site, days }: { lift: Lift; site: Site; days: LiftDay[] },
  pastDays: number,
  sitesById: ReadonlyMap<number, Site>,
): BoardRowDraft[] {
  const retired = lift.status === "retired";
  const current: BoardRowDraft = {
    lift,
    site,
    code: lift.code,
    current: true,
    cells: days.map((d, i) => {
      const state = boardCellState(d, i < pastDays);
      return state === "reserved_elsewhere"
        ? { state, reservation: null, elsewhereSiteName: sitesById.get(d.reservation!.siteId)?.name ?? "" }
        : { state, reservation: d.reservation, elsewhereSiteName: null };
    }),
  };
  // 日期由舊到新，後面的車號蓋掉前面的，留下最近一筆的
  const formerCodes = new Map<number, string>();
  for (const { reservation: r } of days.slice(0, pastDays)) {
    if (r && (retired || r.siteId !== site.id)) formerCodes.set(r.siteId, r.liftCode);
  }
  const former = [...formerCodes].flatMap(([siteId, code]): BoardRowDraft[] => {
    const formerSite = sitesById.get(siteId);
    if (!formerSite) return [];
    const cells = days.map(({ reservation: r }, i): BoardRowDraft["cells"][number] =>
      i < pastDays && r?.siteId === siteId
        ? { state: "reserved", reservation: r, elsewhereSiteName: null }
        : { state: "empty", reservation: null, elsewhereSiteName: null },
    );
    return [{ lift, site: formerSite, code, current: false, cells }];
  });
  return retired ? former : [current, ...former];
}

/**
 * 使用者可以選的開始日：台灣時間的今天到 USER_START_WINDOW_DAYS 天後（含頭尾）。
 * 結束日可以超過這段期間（最遠到最後一個開始日再加 RESERVATION_MAX_DAYS - 1 天）。
 */
export function userStartWindow(now: Date): DateRange {
  const from = taipeiDate(now);
  return { from, to: addDaysToDate(from, USER_START_WINDOW_DAYS) };
}

/** 使用者能不能從這一天開始預約：日期格式正確，而且在可以選的開始日內 */
export function checkUserReservableDate(now: Date, date: string): RuleError | null {
  if (!isDateString(date)) return invalid("日期格式不正確");
  const range = userStartWindow(now);
  if (date < range.from || date > range.to) {
    return { code: "date_out_of_range", message: `開始日只能選今天到 ${USER_START_WINDOW_DAYS} 天後` };
  }
  return null;
}

/** 一段預約的日期：格式正確、結束日不早於開始日、最長 RESERVATION_MAX_DAYS 天（開始日和結束日都算）。使用者和管理者共用 */
export function checkReservationRange(range: DateRange): RuleError | null {
  if (!isDateString(range.from) || !isDateString(range.to)) return invalid("日期格式不正確");
  if (range.to < range.from) return invalid("結束日不能早於開始日");
  if (range.to > addDaysToDate(range.from, RESERVATION_MAX_DAYS - 1)) {
    return { code: "date_out_of_range", message: `一次最多預約 ${RESERVATION_MAX_DAYS} 天` };
  }
  return null;
}

// 結束日可以選的範圍放在 reservation-days（不依賴 store，畫面也能用），這裡沿用原本的匯出
export { endDateWindow } from "./reservation-days";

/** 使用者能不能預約這段日期：日期本身沒問題，而且開始日在今天到 USER_START_WINDOW_DAYS 天後 */
export function checkUserReservableRange(now: Date, range: DateRange): RuleError | null {
  return checkReservationRange(range) ?? checkUserReservableDate(now, range.from);
}

/**
 * 使用者的取消期限：開始日前一天 23:59（台灣時間）以前，只能整段取消。
 * 開始日以第一個有效的日子為準（管理者取消了開頭幾天時，從剩下的第一天算）。
 */
export function userCanCancel(now: Date, reservation: Pick<Reservation, "activeRange">): boolean {
  return reservation.activeRange !== null && taipeiDate(now) < reservation.activeRange.from;
}

/** 使用者能不能提早結束：已經開始（今天是有效的日子），而且今天不是最後一個有效的日子 */
export function userCanEndEarly(now: Date, reservation: Pick<Reservation, "activeRange">): boolean {
  const today = taipeiDate(now);
  const range = reservation.activeRange;
  return range !== null && range.from <= today && today < range.to;
}

/** 使用者現在不能提早結束這筆預約的原因；可以時是 null */
export function cannotEndEarly(now: Date, reservation: Pick<Reservation, "activeRange">): RuleError | null {
  if (userCanEndEarly(now, reservation)) return null;
  const range = reservation.activeRange;
  if (range && taipeiDate(now) < range.from) {
    return { code: "cannot_end_early", message: "預約還沒開始，不能提早結束；要取消請在開始日前一天以前取消" };
  }
  return { code: "cannot_end_early", message: "今天已經是最後一天，不能提早結束" };
}

/** 過了取消期限時給使用者的說明；規則的錯誤訊息和 LINE 卡片共用 */
export const CANCEL_DEADLINE_MESSAGE = "預約當天不能取消，如需更改請聯絡管理者";

/** 預約相關操作紀錄的內容摘要：日期範圍、預約記下的自走車（當時的廠區、車號和出廠序號）、預約人 */
function reservationSummary(
  r: Pick<Reservation, "startDate" | "endDate" | "liftId" | "siteId" | "liftCode" | "liftSerialNumber" | "userId">,
  site: Site | null,
  user: User | null,
) {
  return {
    startDate: r.startDate,
    endDate: r.endDate,
    liftId: r.liftId,
    liftCode: r.liftCode,
    liftSerialNumber: r.liftSerialNumber,
    siteId: r.siteId,
    siteName: site?.name ?? "",
    userId: r.userId,
    userName: user?.name ?? "",
  };
}

/** 使用者預約：自走車、開始日、結束日（含；只預約一天時和開始日相同），note 是選填的備註 */
export type ReserveInput = { liftId: number; startDate: string; endDate: string; note?: string };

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

/** 一筆預約因為某個指令被取消的日子 */
export type CancelledDays = { reservation: ReservationView; days: DateRange };

/** 設定自走車狀態的結果：變更後的自走車，以及因此被取消的預約和日子（依開始日排序，給管理者改派） */
export type LiftStatusChange = { lift: Lift; cancelled: CancelledDays[] };

/**
 * 換廠區：新的廠區，code 是新廠區的車號（沒有給或空白時是進場檢查中）。
 * 這台車今天起還有預約時，要 confirmed 才會換（並取消今天起的日子），否則只回傳會受影響的預約。
 */
export type MoveLiftInput = { siteId: number; code?: string; confirmed?: boolean };

/**
 * 換廠區的結果：
 * - needs_confirmation：這台車今天起還有預約，沒有確認所以什麼都沒改；affected 是會被取消的預約和日子（依開始日排序）。
 * - moved：已經換廠區；cancelled 是因此被取消的預約和日子（依開始日排序，給管理者改派）。
 */
export type LiftMoveOutcome =
  | { status: "needs_confirmation"; affected: CancelledDays[] }
  | { status: "moved"; lift: Lift; cancelled: CancelledDays[] };

/**
 * 自走車被設成維修中、已除役或換廠區時要推播的通知：每位受影響的使用者一則，
 * 列出他在這台車上被取消的所有日期。依每位使用者最早的日期排序。發送紀錄記在他每一筆有日子被取消的預約。
 * 管理者自己也訂了這台車時照樣推播：他未必記得自己有訂。
 * lift、site 是取消前的車和它所在的廠區（換廠區時是原本的廠區）。
 */
export function liftStatusNotifications(
  lift: Lift,
  site: Site | null,
  cause: LiftCancelCause,
  cancelled: Pick<ReservationDay, "reservationId" | "date" | "userId">[],
): Notification[] {
  const byUser = new Map<number, { dates: string[]; reservationIds: number[] }>();
  for (const r of [...cancelled].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const user = byUser.get(r.userId) ?? { dates: [], reservationIds: [] };
    user.dates.push(r.date);
    user.reservationIds.push(r.reservationId);
    byUser.set(r.userId, user);
  }
  return [...byUser].map(([userId, { dates, reservationIds }]) => ({
    userId,
    kind: "reservation.cancelled_by_lift",
    lift: notifiedLift(lift, site),
    cause,
    dates,
    record: { event: "cancelled", reservationIds: ascendingIds(reservationIds) },
  }));
}

/** 推播裡稱呼一台自走車：車子現在的出廠序號、名稱，以及所在的廠區 */
function notifiedLift(lift: Pick<Lift, "id" | "serialNumber" | "name">, site: Site | null): NotifiedLift {
  return { id: lift.id, serialNumber: lift.serialNumber, name: lift.name, siteName: site?.name ?? "" };
}

/** 管理者取消預約時，LINE 通知記在原本的預約 */
function cancelRecord(reservation: Pick<Reservation, "id">): NotificationRecordTarget {
  return { event: "cancelled", reservationIds: [reservation.id] };
}

/** 管理者改派預約時，LINE 通知記在原本的預約；只改派其中幾天時，新車上的新預約也記 */
function reassignRecord(original: Pick<Reservation, "id">, reassigned: Pick<Reservation, "id">): NotificationRecordTarget {
  return { event: "reassigned", reservationIds: ascendingIds([original.id, reassigned.id]) };
}

/**
 * 管理者取消某位使用者的預約（整段或其中幾天）時要推播的通知：推播給預約的使用者本人，range 是被取消的日子。
 * 管理者取消的是自己的預約時照樣推播。發送紀錄記在原本的預約，單純被拆出來的後半段不記。
 */
export function managerCancelNotifications(
  reservation: Pick<Reservation, "id" | "userId">,
  range: DateRange,
  lift: Pick<Lift, "id" | "serialNumber" | "name">,
  site: Site | null,
): Notification[] {
  return [{ userId: reservation.userId, kind: "reservation.cancelled_by_manager", range, lift: notifiedLift(lift, site), record: cancelRecord(reservation) }];
}

/**
 * 管理者改派某位使用者的預約（整段或其中幾天）時要推播的通知：推播給預約的使用者本人，
 * 寫出被改派的日子、原本的廠區和車，以及新的廠區和車。管理者改派的是自己的預約時照樣推播。
 * reassigned 是新車上的那段（整段改派時就是原本的預約）；發送紀錄記在這兩筆。
 */
export function reassignNotifications(
  reservation: Pick<Reservation, "id" | "userId">,
  reassigned: Pick<Reservation, "id">,
  range: DateRange,
  from: { lift: Pick<Lift, "id" | "serialNumber" | "name">; site: Site | null },
  to: { lift: Pick<Lift, "id" | "serialNumber" | "name">; site: Site | null },
): Notification[] {
  return [
    {
      userId: reservation.userId,
      kind: "reservation.reassigned",
      range,
      from: notifiedLift(from.lift, from.site),
      to: notifiedLift(to.lift, to.site),
      record: reassignRecord(reservation, reassigned),
    },
  ];
}

/**
 * 管理者補登成功時要推播的通知：推播給預約人，range 是整段日期，廠區用這筆預約記下的（site 是預約記下的廠區），出廠序號用車子現在的。
 * 整段日期都已經過去、或管理者替自己補登時沒有通知；now 是執行補登的時間。
 */
function managerReserveNotifications(
  reservation: Reservation,
  lift: Pick<Lift, "id" | "serialNumber" | "name">,
  site: Site | null,
  operatorUserId: number | null,
  now: Date,
): Notification[] {
  const { id, userId, startDate, endDate, note } = reservation;
  if (!reserveNotificationDecision({ endDate, userId, operatorUserId, today: taipeiDate(now) }).send) return [];
  return [
    {
      userId,
      kind: "reservation.reserved_by_manager",
      range: { from: startDate, to: endDate },
      lift: notifiedLift(lift, site),
      note,
      record: { event: "reserved", reservationIds: [id] },
    },
  ];
}

/** 管理者取消的結果：原本這筆（取消後），以及取消中間幾天時拆出來的後段 */
export type AdminCancelOutcome = { reservation: Reservation; split: Reservation | null };

/** 管理者改派的結果：新車上的那段，以及改派中間幾天時拆出來、留在原本車上的後段 */
export type ReassignOutcome = { reassigned: Reservation; split: Reservation | null };

/** 管理者補登：替某位已啟用的使用者預約某台自走車的一段日期（含頭尾），可以附備註 */
export type AdminReserveInput = { userId: number; liftId: number; startDate: string; endDate: string; note?: string };

/** 預約管理頁一次最多列出的筆數 */
export const RESERVATION_LIST_PAGE_SIZE = 500;

/** 預約管理頁的篩選條件：日期範圍是台灣時間的日期（YYYY-MM-DD，含頭尾），格式不對的日期忽略 */
export type ReservationListQuery = Omit<ReservationFilter, "limit">;

/** 使用者報修：選好的自走車和故障描述 */
/** 操作紀錄頁一次最多列出的筆數 */
export const AUDIT_LOG_PAGE_SIZE = 500;

/** 操作紀錄頁的篩選條件：日期範圍是台灣時間的日期（YYYY-MM-DD，含頭尾），其他條件見 AuditFilter */
export type AuditLogQuery = Omit<AuditFilter, "since" | "until" | "reservationIds" | "limit"> & { from?: string; to?: string };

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

/**
 * 能不能做未充電回報（GLOSSARY.md「未充電回報」）：已啟用，而且工種是工務、或角色是管理者以上。
 * 聊天室裡管理權限不生效，這裡看的是帳號上的角色，不是 effectiveRole
 */
export function canReportUncharged(user: Pick<User, "status" | "trade" | "role">): boolean {
  return user.status === "active" && (user.trade === "public_works" || user.role === "manager" || user.role === "super_manager");
}

/** 未充電回報可以記給誰：使用日和那天的使用者；reported 是那個使用日已有未撤銷的違規，不能選 */
export type UnchargedCandidate = { usageDate: string; user: User; reported: boolean };

/**
 * 未充電回報的確認卡：哪台車（目前的廠區）、可以記給誰。候選人有一個或兩個；
 * 兩個時第一個是今天的使用者，第二個是前一個使用日的使用者，由回報的人選擇
 */
export type UnchargedPreview = { lift: Lift; site: Site; candidates: UnchargedCandidate[] };

/** 照確認卡送出的未充電回報：送出時重新算一次候選人，這一組不在裡面就不成立 */
export type ReportUnchargedInput = { liftId: number; usageDate: string; userId: number };

/** 未充電違規成立：違規，和當事人在使用日所在月份的違規次數（含這筆） */
export type UnchargedReported = { violation: UnchargedViolation; monthCount: number };

/** 撤銷違規：原因必填 */
export type RevokeUnchargedInput = { reason: string };

/** 撤銷後的違規；monthCount 是撤銷後當事人在使用日所在月份的違規次數 */
export type UnchargedRevoked = { violation: UnchargedViolation; monthCount: number };

/** 標記罰款收訖：哪位使用者、哪個月（YYYY-MM），備註選填 */
export type MarkFineInput = { userId: number; month: string; note?: string };

/** 取消罰款收訖：原因必填 */
export type CancelFineInput = { reason: string };

/** 某個日期所在月份（自然月）的第一天到最後一天 */
export function monthRangeOf(date: string): DateRange {
  const from = `${date.slice(0, 7)}-01`;
  return { from, to: addDaysToDate(addMonthsToDate(from, 1), -1) };
}

/** 每位使用者的違規次數：已撤銷的不算，沒有違規的人不列出 */
function violationCounts(violations: readonly Pick<UnchargedViolation, "userId" | "revokedAt">[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const v of violations) if (v.revokedAt === null) counts.set(v.userId, (counts.get(v.userId) ?? 0) + 1);
  return counts;
}

/** 往回找使用日的範圍：回報日（台灣時間的今天）和之前的 UNCHARGED_LOOKBACK_DAYS - 1 天 */
function unchargedLookback(now: Date): DateRange {
  const today = taipeiDate(now);
  return { from: addDaysToDate(today, -(UNCHARGED_LOOKBACK_DAYS - 1)), to: today };
}

/** 違規的回報日（台灣時間）是不是 date */
const isReportedOn = (v: Pick<UnchargedViolation, "reportedAt">, date: string): boolean => taipeiDate(v.reportedAt) === date;

/** 這個回報日（不管記給誰）已經回報過這台車 */
const UNCHARGED_REPORTED_TODAY: RuleError = { code: "uncharged_reported_today", message: "這台車今天已經有人回報未充電" };
/** 不是今天回報的，但選的使用日（或全部候選人的使用日）已經有違規 */
const UNCHARGED_ALREADY_REPORTED: RuleError = { code: "uncharged_already_reported", message: "已有人回報" };
const UNCHARGED_CHANGED: RuleError = { code: "uncharged_changed", message: "資料已變動，請重新回報" };
const NO_RECENT_USAGE: RuleError = { code: "no_recent_usage", message: `最近 ${UNCHARGED_LOOKBACK_DAYS} 天沒有使用紀錄，無法記違規` };
const UNCHARGED_NOT_FOUND: RuleError = { code: "uncharged_not_found", message: "找不到這筆未充電違規" };
const UNCHARGED_ALREADY_REVOKED: RuleError = { code: "uncharged_already_revoked", message: "這筆違規已經撤銷過了，撤銷不能復原" };
const FINE_NOT_FOUND: RuleError = { code: "fine_not_found", message: "這筆罰款收訖已經取消了，或找不到" };
const FINE_BELOW_LIMIT: RuleError = {
  code: "fine_below_limit",
  message: `這個月的違規次數不到 ${UNCHARGED_MONTHLY_LIMIT} 次，不能標記罰款收訖`,
};

const UNCHARGED_LIFT_GONE: RuleError = { code: "lift_unavailable", message: "找不到這台自走車，或它已經除役" };

export type SiteInput = { name: string };

/** 新增自走車：出廠序號必填（同廠區未除役的車不能重複）；車號可以空著（進場檢查中） */
export type CreateLiftInput = { siteId: number; serialNumber: string; code?: string; name: string; note: string };
/**
 * 管理者修改名稱、備註和車號；code 沒有給（undefined）時車號不變。
 * 出廠序號只能由最高管理者修正（correctLiftSerialNumber），廠區只能用換廠區（moveLift）改
 */
export type UpdateLiftInput = { name: string; note: string; code?: string };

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

  /**
   * 連帶取消（自走車設成維修中、除役，或使用者被停用）：在交易中取消這些今天起的有效預約日，
   * 已經過去的日子保留；還沒開始的預約因此整段取消。days 要已經鎖住（依上鎖順序）。
   * 每筆受影響的預約寫一筆操作紀錄，寫明被取消的日子和原因；回傳受影響的預約和日子，依開始日排序。
   */
  async function cancelFromToday(
    tx: Store,
    ctx: CommandContext,
    op: ResolvedOperator,
    days: readonly ReservationDay[],
    today: string,
    reason: DayCancelReason,
    auditReason: string,
  ): Promise<CancelledDays[]> {
    // 先把每一筆都鎖住並取消，一般讀取放在所有鎖定讀取之後
    const locked: { id: number; before: Reservation; range: DateRange }[] = [];
    for (const id of ascendingIds(days.map((d) => d.reservationId))) {
      const before = await tx.reservations.lock(id);
      // 預約日已經鎖住，不會被別人取消；萬一發生就整筆撤回，避免只取消一部分
      if (!before) throw new Error(`預約 ${id} 不存在`);
      const done = await tx.reservations.cancelDays(id, { from: today, to: LAST_DATE }, { at: ctx.now, by: ctx.actor, reason });
      if (done.length === 0) throw new Error(`預約 ${id} 取消失敗`);
      locked.push({ id, before, range: { from: done[0].date, to: done[done.length - 1].date } });
    }
    const cancelled: CancelledDays[] = [];
    for (const { id, before, range } of locked) {
      const [after, site, user] = await Promise.all([
        tx.reservations.findById(id),
        tx.sites.findById(before.siteId),
        tx.users.findById(before.userId),
      ]);
      if (!after) throw new Error(`預約 ${id} 不存在`);
      await tx.auditLog.append({
        occurredAt: ctx.now,
        ...auditActor(op),
        action: "reservation.cancelled",
        target: { type: "reservation", id },
        summary: { ...reservationSummary(before, site, user), days: range, reason: auditReason },
      });
      cancelled.push({ reservation: viewOf(after, user), days: range });
    }
    return cancelled.sort((a, b) => compareReservations(a.reservation, b.reservation));
  }

  /**
   * 這個廠區已經有其他未除役的車（exceptLiftId 以外）用這個出廠序號時，回傳出廠序號重複；已除役的車和別的廠區的車不算。
   * 呼叫前要先鎖住廠區（新增、修正出廠序號、換入都先鎖廠區），同廠區的檢查才會排隊、不被並發繞過
   */
  async function checkSerialNumber(tx: Store, site: Site, serialNumber: string, exceptLiftId?: number): Promise<RuleError | null> {
    const holders = (await tx.lifts.listBySerialNumber(serialNumber)).filter(
      (l) => l.siteId === site.id && l.status !== "retired" && l.id !== exceptLiftId,
    );
    return holders.length > 0 ? liftSerialTaken(site, serialNumber) : null;
  }

  /** 儲存丟出出廠序號重複的錯誤時（並發時才會發生），換成給人看的原因 */
  async function duplicateSerialError(siteId: number, serialNumber: string): Promise<RuleError> {
    const site = await store.sites.findById(siteId);
    return liftSerialTaken(site ?? { id: siteId, name: "", status: "active" }, serialNumber);
  }

  /** 儲存丟出車號重複的錯誤時（並發時才會發生），換成給人看的原因 */
  async function duplicateCodeError(siteId: number, code: string | null): Promise<RuleError> {
    const site = await store.sites.findById(siteId);
    const holder = code === null ? null : await store.lifts.findByCode(siteId, code);
    return liftCodeTaken(site ?? { id: siteId, name: "", status: "active" }, code ?? "", holder);
  }

  /**
   * 這些今天起的有效預約日如果被取消，會影響哪些預約和日子（不做任何修改），依開始日排序。
   * 給換廠區先提示管理者；days 要已經鎖住。
   */
  async function affectedFromToday(tx: Store, days: readonly ReservationDay[], today: string): Promise<CancelledDays[]> {
    const affected: CancelledDays[] = [];
    for (const id of ascendingIds(days.map((d) => d.reservationId))) {
      const mine = days.filter((d) => d.reservationId === id && d.date >= today).map((d) => d.date).sort();
      const [reservation, user] = await Promise.all([tx.reservations.findById(id), tx.users.findById(days.find((d) => d.reservationId === id)!.userId)]);
      if (!reservation || mine.length === 0) continue;
      affected.push({ reservation: viewOf(reservation, user), days: { from: mine[0], to: mine[mine.length - 1] } });
    }
    return affected.sort((a, b) => compareReservations(a.reservation, b.reservation));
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

    /** 最高管理者修改廠區名稱；預約記的是廠區本身，所以舊的預約也會顯示新名稱。名稱沒有改變時不寫操作紀錄 */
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
          if (name.name === before.name) return before;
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
          return { code: "site_has_lifts", message: siteHasLiftsMessage(before.name, remaining.map((l) => l.serialNumber)) };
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
    /**
     * 新增自走車到某個使用中的廠區：出廠序號必填，同廠區已經有未除役的車用這個序號時擋下；
     * 車號可以空著（進場檢查中），有填時在同一廠區內不能重複；廠區未除役的車（含進場檢查中）最多 SITE_LIFT_LIMIT 台
     */
    async createLift(ctx: CommandContext, raw: CreateLiftInput): Promise<CommandResult<Lift>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const serial = validateSerialNumber(raw.serialNumber ?? "");
      if (!serial.ok) return serial;
      const code = validateLiftCode(raw.code);
      if (!code.ok) return code;
      const input = { serialNumber: serial.serialNumber, code: code.code, name: raw.name.trim(), note: raw.note.trim() };
      if (!input.name) return fail(invalid("自走車名稱不能空白"));
      try {
        const outcome = await store.transaction(async (tx): Promise<Lift | RuleError> => {
          // 先鎖住廠區，再確認狀態：管理者可能剛好同時停用這個廠區。
          // 同一個廠區的新增也因此排隊，第二筆會看到第一筆的車號
          const site = await tx.sites.lock(raw.siteId);
          if (!site) return siteNotFound();
          if (site.status !== "active") return siteDisabled(site);
          const codeHolder = input.code === null ? null : await tx.lifts.findByCode(site.id, input.code);
          if (input.code !== null && codeHolder) return liftCodeTaken(site, input.code, codeHolder);
          // 廠區鎖讓同一個廠區的新增、換入排隊，所以這裡數到的車包含先完成的那幾筆
          const full = checkSiteHasRoom(site, await tx.lifts.list());
          if (full) return full;
          const serialTaken = await checkSerialNumber(tx, site, input.serialNumber);
          if (serialTaken) return serialTaken;
          const lift = await tx.lifts.insert({ ...input, siteId: site.id, status: "available" });
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: "lift.created",
            target: { type: "lift", id: lift.id },
            summary: {
              siteId: site.id,
              siteName: site.name,
              serialNumber: lift.serialNumber,
              code: lift.code,
              name: lift.name,
              note: lift.note,
            },
          });
          return lift;
        });
        if ("message" in outcome) return fail(outcome);
        return { ok: true, value: outcome, notifications: [] };
      } catch (err) {
        // 車號或出廠序號重複：沒有鎖定的儲存實作才會發生
        if (!(err instanceof UniqueViolationError)) throw err;
        if (err.field === "serialNumber") return fail(await duplicateSerialError(raw.siteId, input.serialNumber));
        return fail(await duplicateCodeError(raw.siteId, input.code));
      }
    },

    /**
     * 管理者幫自走車換廠區：已除役的車不能換；新廠區要是使用中，未除役的車（含進場檢查中）不能超過 SITE_LIFT_LIMIT 台，
     * 也不能已經有未除役的車用這台車的出廠序號。
     * 舊車號清空；新廠區的車號可以同時填（同一廠區內不能重複），也可以先空著（進場檢查中）。
     * 這台車今天（台灣時間）起還有有效預約時，沒有 confirmed 就只回傳會受影響的預約，什麼都不改；
     * 確認後，做法比照設成維修中：換廠區，今天起的日子取消（過去的日子保留），每筆取消寫入操作紀錄，
     * 並對每位受影響的使用者產生一則通知（以原本的廠區和現在的出廠序號稱呼這台車）。
     */
    async moveLift(ctx: CommandContext, liftId: number, input: MoveLiftInput): Promise<CommandResult<LiftMoveOutcome>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const code = validateLiftCode(input.code);
      if (!code.ok) return code;
      const siteId = Number(input.siteId);
      const today = taipeiDate(ctx.now);
      // 上鎖計畫：這台車今天起有效預約日的使用者（連帶取消時外鍵檢查要鎖使用者，見上鎖順序的說明）
      const userIds = (await store.reservations.listActiveDays({ from: today, to: LAST_DATE }))
        .filter((d) => d.liftId === liftId)
        .map((d) => d.userId);
      type Moved = { status: "moved"; lift: Lift; cancelled: CancelledDays[]; before: Lift; from: Site | null; days: ReservationDay[] };
      try {
        const outcome = await store.transaction(async (tx): Promise<Moved | { status: "needs_confirmation"; affected: CancelledDays[] } | RuleError> => {
          // 依上鎖順序先鎖住新廠區、自走車、預約的使用者和它之後的有效預約日，再做一般讀取
          // （MariaDB 的一般讀取會建立讀取快照，之後的鎖定讀取會衝突）。
          // 鎖住新廠區再確認狀態：和停用新廠區、把別的車放進新廠區不會交錯
          const to = await tx.sites.lock(siteId);
          // 鎖住自走車：和預約、設定狀態不會交錯，預約記下的廠區和車號一定是換之前或換之後的
          const before = await tx.lifts.lock(liftId);
          if (!before) return liftNotFound();
          // 鎖住車之後才判斷，和同時進行的除役不會交錯
          if (before.status === "retired") return liftRetired(before, await tx.sites.findById(before.siteId), "不能換廠區");
          for (const id of ascendingIds(userIds)) await tx.users.lock(id);
          // 已經鎖住車，不會再有新的預約進來，這裡鎖到的就是全部要取消的日子
          const upcoming = await tx.reservations.lockActiveDaysForLift(liftId, today);
          await lockMissing(tx.users, upcoming.map((d) => d.userId), userIds);
          if (!to) return siteNotFound();
          const from = before.siteId === to.id ? to : await tx.sites.findById(before.siteId);
          if (before.siteId === to.id) return invalid(`自走車 ${labelOf(before, from)} 已經在${to.name}`);
          if (to.status !== "active") return siteDisabled(to);
          const codeHolder = code.code === null ? null : await tx.lifts.findByCode(to.id, code.code);
          if (code.code !== null && codeHolder) return liftCodeTaken(to, code.code, codeHolder);
          const full = checkSiteHasRoom(to, await tx.lifts.list());
          if (full) return full;
          // 先於確認取消預約：不會確認後又被擋下
          const serialTaken = await checkSerialNumber(tx, to, before.serialNumber, liftId);
          if (serialTaken) return serialTaken;
          if (upcoming.length > 0 && !input.confirmed) {
            return { status: "needs_confirmation", affected: await affectedFromToday(tx, upcoming, today) };
          }
          const after = await tx.lifts.update(liftId, { siteId: to.id, code: code.code });
          if (!after) return liftNotFound();
          const cancelled = await cancelFromToday(tx, ctx, op, upcoming, today, "lift_moved", "lift.moved");
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: "lift.moved",
            target: { type: "lift", id: liftId },
            summary: {
              serialNumber: before.serialNumber,
              before: { siteId: before.siteId, siteName: from?.name ?? "", code: before.code },
              after: { siteId: to.id, siteName: to.name, code: after.code },
              cancelledReservationIds: cancelled.map((c) => c.reservation.id),
            },
          });
          return { status: "moved", lift: after, cancelled, before, from, days: upcoming };
        });
        if ("message" in outcome) return fail(outcome);
        if (outcome.status === "needs_confirmation") return { ok: true, value: outcome, notifications: [] };
        const { lift, cancelled, before, from, days } = outcome;
        return {
          ok: true,
          value: { status: "moved", lift, cancelled },
          notifications: liftStatusNotifications(before, from, "moved", days),
        };
      } catch (err) {
        if (!(err instanceof UniqueViolationError)) throw err;
        if (err.field === "serialNumber") {
          const lift = await store.lifts.findById(liftId);
          return fail(await duplicateSerialError(siteId, lift?.serialNumber ?? ""));
        }
        return fail(await duplicateCodeError(siteId, code.code));
      }
    },

    /**
     * 管理者修改名稱、備註和車號（給進場檢查中的車車號，或改成別的車號；同一廠區內不能重複）。
     * 已經有車號的車不能清空車號（換廠區時才會清空）；今天起還有有效預約的車不能改車號。
     * 已除役的車只能改備註：送出的名稱和車號要跟目前相同（或沒有給車號）。
     * 之前的預約和操作紀錄仍然是當時的車號。
     * 名稱、備註、車號都沒有改變時不寫操作紀錄。
     */
    async updateLift(ctx: CommandContext, liftId: number, raw: UpdateLiftInput): Promise<CommandResult<Lift>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const name = raw.name.trim();
      const note = raw.note.trim();
      if (!name) return fail(invalid("自走車名稱不能空白"));
      const code = raw.code === undefined ? null : validateLiftCode(raw.code);
      if (code && !code.ok) return code;
      try {
        const outcome = await store.transaction(async (tx): Promise<Lift | RuleError> => {
          // 鎖住自走車：和換廠區、預約同一台車不會交錯（預約記下的車號一定是改之前或改之後的）
          const before = await tx.lifts.lock(liftId);
          if (!before) return liftNotFound();
          // 送出的車號和存著的一樣就是沒有改：之前存進去、還沒整理過的車號（例如全形的）不會因為改備註而變動
          const nextCode = code && raw.code !== before.code ? code.code : before.code;
          const site = await tx.sites.findById(before.siteId);
          if (before.status === "retired" && (name !== before.name || nextCode !== before.code)) {
            return liftRetired(before, site, "只能改備註");
          }
          if (nextCode === null && before.code !== null) return invalid("車號不能清空；換廠區時才會清空車號");
          if (nextCode !== before.code) {
            // 今天起還有有效預約時不能改車號：預約記下的是當時的車號，改了以後收據、推播和現場的車號會對不上，
            // 舊車號也可能馬上給同廠區另一台車用。已經鎖住這台車，不會再有新的預約進來
            const today = taipeiDate(ctx.now);
            const upcoming = (await tx.reservations.listActiveDays({ from: today, to: LAST_DATE })).some((d) => d.liftId === liftId);
            if (upcoming) return invalid(`${labelOf(before, site)} 今天起還有預約，不能改車號；等這些預約結束或取消後再改`);
          }
          if (nextCode !== null && nextCode !== before.code) {
            const taken = await tx.lifts.findByCode(before.siteId, nextCode);
            if (taken && taken.id !== liftId) return liftCodeTaken(site ?? { id: before.siteId, name: "", status: "active" }, nextCode, taken);
          }
          if (name === before.name && note === before.note && nextCode === before.code) return before;
          const after = await tx.lifts.update(liftId, { name, note, code: nextCode });
          if (!after) return liftNotFound();
          const changedCode = after.code !== before.code;
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: "lift.updated",
            target: { type: "lift", id: liftId },
            summary: {
              siteId: before.siteId,
              code: after.code,
              serialNumber: before.serialNumber,
              before: { name: before.name, note: before.note, ...(changedCode ? { code: before.code } : {}) },
              after: { name: after.name, note: after.note, ...(changedCode ? { code: after.code } : {}) },
            },
          });
          return after;
        });
        if ("code" in outcome && "message" in outcome) return fail(outcome);
        return { ok: true, value: outcome as Lift, notifications: [] };
      } catch (err) {
        if (!(err instanceof UniqueViolationError)) throw err;
        const lift = await store.lifts.findById(liftId);
        return fail(await duplicateCodeError(lift?.siteId ?? 0, code?.ok ? code.code : null));
      }
    },

    /**
     * 最高管理者（和系統管理員）修正填錯的出廠序號，寫入操作紀錄；同廠區已經有其他未除役的車用這個序號時擋下。
     * 已除役的車不能修正；和目前的出廠序號相同時不做任何修改，也不寫操作紀錄。之前的預約和操作紀錄仍然是當時的出廠序號。
     */
    async correctLiftSerialNumber(ctx: CommandContext, liftId: number, raw: string): Promise<CommandResult<Lift>> {
      const op = await authorize(ctx, "lifts.correct_serial");
      if ("code" in op) return fail(op);
      const serial = validateSerialNumber(raw);
      if (!serial.ok) return serial;
      const serialNumber = serial.serialNumber;
      // 上鎖計畫：交易外讀到的車子所在廠區（見上鎖順序的說明）
      const planned = await store.lifts.findById(liftId);
      if (!planned) return fail(liftNotFound());
      try {
        const outcome = await store.transaction(async (tx): Promise<Lift | RuleError> => {
          // 依上鎖順序先鎖住車子所在的廠區再鎖車：同廠區的新增、修正、換入因此排隊，序號檢查不會被並發繞過
          const plannedSite = await tx.sites.lock(planned.siteId);
          const before = await tx.lifts.lock(liftId);
          if (!before) return liftNotFound();
          // 計畫之後剛好換了廠區：以鎖住後讀到的為準，補鎖新的廠區
          const site = before.siteId === planned.siteId ? plannedSite : await tx.sites.lock(before.siteId);
          if (before.status === "retired") return liftRetired(before, site, "不能修正出廠序號");
          if (before.serialNumber === serialNumber) return before;
          const taken = await checkSerialNumber(tx, site ?? { id: before.siteId, name: "", status: "active" }, serialNumber, liftId);
          if (taken) return taken;
          const after = await tx.lifts.update(liftId, { serialNumber });
          if (!after) return liftNotFound();
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: "lift.updated",
            target: { type: "lift", id: liftId },
            summary: {
              siteId: after.siteId,
              code: after.code,
              serialNumber: after.serialNumber,
              before: { serialNumber: before.serialNumber },
              after: { serialNumber: after.serialNumber },
            },
          });
          return after;
        });
        if ("message" in outcome) return fail(outcome);
        return { ok: true, value: outcome, notifications: [] };
      } catch (err) {
        // 出廠序號重複：沒有鎖定的儲存實作才會發生
        if (!(err instanceof UniqueViolationError) || err.field !== "serialNumber") throw err;
        const lift = await store.lifts.findById(liftId);
        return fail(await duplicateSerialError(lift?.siteId ?? planned.siteId, serialNumber));
      }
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
      // 上鎖計畫：這台車今天起有效預約日的使用者（連帶取消時外鍵檢查要鎖使用者，見上鎖順序的說明）
      const userIds =
        status === "available"
          ? []
          : (await store.reservations.listActiveDays({ from: today, to: LAST_DATE })).filter((d) => d.liftId === liftId).map((d) => d.userId);
      const outcome = await store.transaction(
        async (tx): Promise<(LiftStatusChange & { site: Site | null; days: ReservationDay[] }) | RuleError> => {
          // 依上鎖順序先鎖住自走車、預約的使用者和有效的預約日，再做任何一般讀取：
          // 鎖住自走車後，別人不能同時預約這台車；鎖住預約日後，使用者不能同時取消它們
          const before = await tx.lifts.lock(liftId);
          if (!before) return liftNotFound();
          if (before.status === "retired") {
            return liftRetired(before, await tx.sites.findById(before.siteId), "不能再變更狀態");
          }
          if (before.status === status) {
            return {
              code: "lift_status_unchanged",
              message: `自走車 ${labelOf(before, await tx.sites.findById(before.siteId))} 已經是${LIFT_STATUS_LABEL[status]}`,
            };
          }
          for (const id of ascendingIds(userIds)) await tx.users.lock(id);
          // 已經鎖住車，不會再有新的預約進來，這裡鎖到的就是全部要取消的日子
          const toCancel = status === "available" ? [] : await tx.reservations.lockActiveDaysForLift(liftId, today);
          // 計畫之後才成立的預約：補鎖它的使用者（見上鎖順序的說明）
          await lockMissing(tx.users, toCancel.map((d) => d.userId), userIds);
          // 一般讀取放在鎖定之後
          const site = await tx.sites.findById(before.siteId);
          const after = await tx.lifts.update(liftId, { status });
          if (!after) return liftNotFound();
          const cancelled =
            status === "available"
              ? []
              : await cancelFromToday(tx, ctx, op, toCancel, today, status === "maintenance" ? "maintenance" : "retired", LIFT_STATUS_ACTION[status]);
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: LIFT_STATUS_ACTION[status],
            target: { type: "lift", id: liftId },
            summary: {
              siteId: after.siteId,
              code: after.code,
              serialNumber: after.serialNumber,
              before: before.status,
              after: after.status,
              cancelledReservationIds: cancelled.map((c) => c.reservation.id),
            },
          });
          return { lift: after, site, cancelled, days: toCancel };
        },
      );
      if ("code" in outcome) return fail(outcome);
      const notifications =
        status === "available" ? [] : liftStatusNotifications(outcome.lift, outcome.site, status, outcome.days);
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
      // 上鎖計畫：他今天起有效預約的車（連帶取消時外鍵檢查要鎖車，見上鎖順序的說明）
      const liftIds = (await store.reservations.listActiveForUser(userId, today)).map((r) => r.liftId);
      const outcome = await store.transaction(async (tx): Promise<UserDisableOutcome | RuleError> => {
        // 依上鎖順序先鎖住預約的車、使用者和他的有效預約日，再做任何一般讀取：
        // 鎖住使用者後，他不能同時預約；鎖住預約日後，他不能同時取消它們
        for (const id of ascendingIds(liftIds)) await tx.lifts.lock(id);
        const before = await tx.users.lock(userId);
        if (!before) return userNotFound();
        const denied = cannotManage(op, before);
        if (denied) return denied;
        if (before.status === "disabled") {
          return { code: "user_already_disabled", message: `${before.name}已經停用` };
        }
        // 已經鎖住使用者，他不會再有新的預約，這裡鎖到的就是全部要取消的日子
        const toCancel = await tx.reservations.lockActiveDaysForUser(userId, today);
        // 計畫之後才成立或被改派的預約：補鎖它的車（見上鎖順序的說明）
        await lockMissing(tx.lifts, toCancel.map((d) => d.liftId), liftIds);
        const after = await tx.users.update(userId, { status: "disabled" });
        if (!after) return userNotFound();
        const cancelled = await cancelFromToday(tx, ctx, op, toCancel, today, "user_disabled", "user.disabled");
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "user.disabled",
          target: { type: "user", id: userId },
          summary: {
            name: after.name,
            before: before.status,
            after: after.status,
            cancelledReservationIds: cancelled.map((c) => c.reservation.id),
          },
        });
        return { user: after, cancelled };
      });
      if ("code" in outcome) return fail(outcome);
      // 停用連帶取消不推播
      return { ok: true, value: outcome, notifications: [] };
    },

    /** 管理者修改使用者的名字、備註、電話和工種。都沒有改變時不寫操作紀錄。 */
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
        // 沒有給的電話和工種維持原樣，視為沒有改變；null 是清除
        const unchanged =
          name.name === before.name &&
          note === before.note &&
          (phone === undefined || phone === before.phone) &&
          (trade === undefined || trade === before.trade);
        if (unchanged) return before;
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
     * 使用者替自己預約某台自走車的一段日期；送出即成立，不用審核。整段成立或整段失敗：
     * 範圍裡只要有一天訂不到，整段都不成立，錯誤帶上卡住的日期（blockedDates）。
     * note 是選填的備註（頭尾空白會去掉）；沒有給或空白時不記備註。
     */
    async reserve(ctx: CommandContext, input: ReserveInput): Promise<CommandResult<Reservation>> {
      const note = validateReservationNote(input.note);
      if (!note.ok) return note;
      const checked = await precheckReserve(ctx, input);
      if ("code" in checked) return fail(checked);
      const { op, user, lift, site, range } = checked;
      return insertReservation(ctx, op, { user, lift, site, range, note: note.note }, USER_DISABLED_MESSAGE, "你");
    },

    /**
     * 管理者補登：替任何已啟用的使用者預約一段日期，開始日不限制（包括過去），不受 30 天上限限制；
     * 每段一樣最多 RESERVATION_MAX_DAYS 天，仍然遵守「一台車一天只屬於一個人」與整段成立或失敗（這個人那幾天已經有別台車的預約也可以），
     * 維修中、已除役的自走車也不能預約。
     * 日期包含今天或之後的日子、而且不是替自己補登時，推播給預約人（見 managerReserveNotifications）。
     */
    async adminReserve(ctx: CommandContext, input: AdminReserveInput): Promise<CommandResult<Reservation>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const userId = Number(input.userId);
      const range = { from: input.startDate, to: input.endDate };
      const badRange = checkReservationRange(range);
      if (badRange) return fail(badRange);
      const note = validateReservationNote(input.note);
      if (!note.ok) return note;
      const user = await store.users.findById(userId);
      if (!user) return fail(userNotFound());
      if (user.status !== "active") return fail(userNotActiveForManager(user));
      const lift = await store.lifts.findById(Number(input.liftId));
      if (!lift) return fail(liftNotFound());
      const site = await store.sites.findById(lift.siteId);
      if (lift.status !== "available") return fail(liftUnavailable(lift, site));
      if (lift.code === null) return fail(liftPendingCheck(lift, site));
      const conflict = await describeConflict(range, lift, user.id, user.name);
      if (conflict) return fail(conflict);
      return insertReservation(ctx, op, { user, lift, site, range, note: note.note }, null, user.name, (reservation, reservedSite) =>
        managerReserveNotifications(reservation, lift, reservedSite, op.userId, ctx.now),
      );
    },
  };

  /** 使用者未啟用時給管理者的說明 */
  function userNotActiveForManager(user: User): RuleError {
    return { code: "user_not_active", message: `${user.name}${user.status === "pending" ? "尚未啟用" : "已停用"}，不能預約` };
  }

  /**
   * 在交易中建立預約（連同範圍裡的每一天）並寫入一筆操作紀錄：依上鎖順序鎖住廠區、自走車和使用者，再確認一次狀態。
   * disabledMessage 是使用者已不是已啟用時的說明（null 時用給管理者的說明）；who 是衝突訊息裡稱呼使用者的方式。
   * notify 產生預約成立後要推播的通知（site 是預約記下的廠區）；聊天室預約用回覆訊息，沒有通知。
   */
  async function insertReservation(
    ctx: CommandContext,
    op: ResolvedOperator,
    input: { user: User; lift: Lift; site: Site | null; range: DateRange; note: string },
    disabledMessage: string | null,
    who: string,
    notify: (reservation: Reservation, site: Site | null) => Notification[] = () => [],
  ): Promise<CommandResult<Reservation>> {
    const { user, lift, site, range } = input;
    const userId = user.id;
    try {
      const outcome = await store.transaction(async (tx): Promise<{ reservation: Reservation; site: Site | null } | RuleError> => {
        // 依上鎖順序：廠區 → 自走車 → 使用者。上鎖計畫是交易外讀到的車子所在廠區（新增預約時外鍵檢查要鎖廠區）
        const plannedSite = await tx.sites.lock(lift.siteId);
        // 鎖住自走車再確認一次狀態：管理者可能剛好同時把這台車設成維修中或除役
        const current = await tx.lifts.lock(lift.id);
        if (!current) return liftNotFound();
        // 鎖住使用者再確認一次狀態：管理者可能剛好同時停用他（停用會連帶取消今天起的日子）
        // 一般讀取放在所有鎖定讀取之後
        const me = await tx.users.lock(userId);
        // 計畫之後車子剛好換了廠區：以鎖住後讀到的為準，補鎖新廠區
        const currentSite = current.siteId === lift.siteId ? plannedSite : await tx.sites.lock(current.siteId);
        if (current.status !== "available") return liftUnavailable(current, currentSite);
        if (current.code === null) return liftPendingCheck(current, currentSite);
        if (!me) return userNotFound();
        if (me.status !== "active") {
          return disabledMessage ? { code: "user_not_active", message: disabledMessage } : userNotActiveForManager(me);
        }
        // 記下預約當時的廠區（以鎖住後讀到的為準）：之後車子換廠區，這筆預約仍屬於原本的廠區。
        // 範圍裡任何一天這台車已被預約時，儲存丟出唯一性錯誤，整筆撤回
        const reservation = await tx.reservations.insert({
          startDate: range.from,
          endDate: range.to,
          liftId: lift.id,
          siteId: current.siteId,
          liftCode: current.code,
          liftSerialNumber: current.serialNumber,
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
          summary: { ...reservationSummary(reservation, currentSite, me), note: reservation.note },
        });
        return { reservation, site: currentSite };
      });
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome.reservation, notifications: notify(outcome.reservation, outcome.site) };
    } catch (err) {
      if (!(err instanceof UniqueViolationError)) throw err;
      const raced = await describeConflict(range, lift, userId, who);
      if (raced) return fail(raced);
      // 對方的預約在這段期間又被取消了：仍依違反的約束回報
      return fail({ code: "lift_taken", message: `自走車 ${labelOf(lift, site)} 在這段日期已被預約，請改選別台或換日期`, blockedDates: [] });
    }
  }

  /**
   * 在交易內依上鎖順序鎖住預約的車、使用者和預約本身，再確認仍然有效（和 expectedLiftId 有給時車子沒變），
   * 才取消並寫入一筆操作紀錄。使用者整段取消、管理者取消整段或其中幾天共用；鎖住同一筆預約，和改派、提早結束互斥。
   * days 沒有給時取消全部有效的日子；有給時要在有效的日子裡。取消中間幾天時，後面剩下的日子搬到新的預約（split）。
   * before 是交易外讀到的預約，用來決定要鎖哪台車。
   * 回傳取消後的預約、被取消的日子和取消當時的車、廠區（可能剛被改派，推播和操作紀錄以這個為準）。
   */
  async function cancelLocked(
    ctx: CommandContext,
    op: ResolvedOperator,
    user: User | null,
    before: Reservation,
    options: { reason: DayCancelReason; days?: DateRange; expectedLiftId?: number },
  ): Promise<{ cancelled: Reservation; days: DateRange; split: Reservation | null; lift: Lift | null; site: Site | null } | RuleError> {
    const reservationId = before.id;
    return store.transaction(async (tx) => {
      // 取消會改到含車和使用者的唯一索引，拆段會新增含車、使用者、廠區的預約，外鍵檢查要鎖這些：
      // 先依順序鎖住廠區 → 車 → 使用者 → 預約。上鎖計畫是交易外讀到的預約（before）
      await tx.sites.lock(before.siteId);
      const plannedLift = await tx.lifts.lock(before.liftId);
      await tx.users.lock(before.userId);
      const current = await tx.reservations.lock(reservationId);
      if (!current || !current.activeRange) return reservationNotActive();
      if (options.expectedLiftId !== undefined && current.liftId !== options.expectedLiftId) return reservationReassigned();
      // 計畫之後剛被改派到別台車：以鎖住後讀到的為準，補鎖那台車和廠區
      if (current.siteId !== before.siteId) await tx.sites.lock(current.siteId);
      const lift = current.liftId === before.liftId ? plannedLift : await tx.lifts.lock(current.liftId);
      const active = current.activeRange;
      const days = options.days ?? active;
      if (days.from < active.from || days.to > active.to) return notWithinActive(active);
      const done = await tx.reservations.cancelDays(reservationId, days, { at: ctx.now, by: ctx.actor, reason: options.reason });
      if (done.length === 0) return reservationNotActive();
      // 有效的日子永遠連續：取消中間幾天時，後面剩下的日子搬到新的預約，同一位使用者
      const split =
        days.from > active.from && days.to < active.to
          ? await tx.reservations.split(
              reservationId,
              { from: addDaysToDate(days.to, 1), to: current.endDate },
              reservationLiftOf(current),
              { createdAt: ctx.now, createdBy: ctx.actor },
            )
          : null;
      // 一般讀取放在所有鎖定讀取之後
      const [cancelled, site] = await Promise.all([tx.reservations.findById(reservationId), tx.sites.findById(current.siteId)]);
      if (!cancelled) return reservationNotActive();
      await tx.auditLog.append({
        occurredAt: ctx.now,
        ...auditActor(op),
        action: "reservation.cancelled",
        target: { type: "reservation", id: reservationId },
        summary: { ...reservationSummary(current, site, user), days, ...(split ? { splitReservationId: split.id } : {}) },
      });
      return { cancelled, days, split, lift, site };
    });
  }

  /** 管理者指定的日子不在這筆預約有效的日子裡 */
  function notWithinActive(active: DateRange): RuleError {
    return invalid(`只能處理這筆預約有效的日子（${formatRangeLabel(active)}）`);
  }

  /** 管理者指定的日子：沒有給時是整段；有給時要格式正確、結束不早於開始 */
  function checkDays(days: DateRange | undefined): RuleError | null {
    if (days === undefined) return null;
    if (!isDateString(days.from) || !isDateString(days.to)) return invalid("日期格式不正確");
    if (days.to < days.from) return invalid("結束日不能早於開始日");
    return null;
  }

  const cancelCommands = {
    /**
     * 送出通知之後（或送出失敗），由 LINE 轉接層替每一筆受影響的預約各留一筆發送紀錄；at 是送出的時間。
     * 這是系統自己記的結果，不是誰的操作，所以不帶操作者、也不寫操作紀錄。存不進去時丟出錯誤。
     */
    async recordNotificationDelivery(at: Date, { event, reservationIds }: NotificationRecordTarget, result: "sent" | "failed"): Promise<void> {
      await store.reservationNotifications.insert(reservationIds.map((reservationId) => ({ reservationId, event, result, occurredAt: at })));
    },

    /**
     * 使用者整段取消自己的預約；只能在開始日前一天 23:59 以前取消，不能只取消其中幾天。
     * 取消採軟刪除，預約和每一天的紀錄仍然保留。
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
      if (!userCanCancel(ctx.now, before)) {
        return fail({ code: "cancel_deadline_passed", message: CANCEL_DEADLINE_MESSAGE });
      }
      const op = await resolveOperator(ctx);
      if ("code" in op) return fail(op);
      const user = await store.users.findById(before.userId);
      const outcome = await cancelLocked(ctx, op, user, before, { reason: "user_cancelled", expectedLiftId });
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome.cancelled, notifications: [] };
    },

    /**
     * 使用者提早結束自己的預約：開始日當天起、最後一天的前一天以前可以。
     * 今天照算，明天起的日子取消（原因：提早結束），釋出給別人預約。最後一天和還沒開始的預約不能提早結束。
     * expectedLiftId 同 cancelReservation。
     */
    async endReservationEarly(ctx: CommandContext, reservationId: number, expectedLiftId?: number): Promise<CommandResult<Reservation>> {
      if (ctx.actor.type !== "user") return fail({ code: "forbidden", message: "只有使用者可以提早結束自己的預約" });
      const actor = ctx.actor;
      const before = await store.reservations.findById(reservationId);
      if (!before) return fail(reservationNotFound());
      if (before.userId !== actor.userId) return fail({ code: "forbidden", message: "不能提早結束別人的預約" });
      if (before.status !== "active") return fail(reservationNotActive());
      const cannot = cannotEndEarly(ctx.now, before);
      if (cannot) return fail(cannot);
      const op = await resolveOperator(ctx);
      if ("code" in op) return fail(op);
      const user = await store.users.findById(before.userId);
      const today = taipeiDate(ctx.now);
      const outcome = await store.transaction(async (tx): Promise<Reservation | RuleError> => {
        // 上鎖順序同取消：車 → 使用者 → 預約；提早結束只取消日子，不新增預約
        await tx.lifts.lock(before.liftId);
        await tx.users.lock(before.userId);
        const current = await tx.reservations.lock(reservationId);
        if (!current || !current.activeRange) return reservationNotActive();
        if (expectedLiftId !== undefined && current.liftId !== expectedLiftId) return reservationReassigned();
        // 預約已經被改派到別台車時，也鎖住現在那台車
        if (current.liftId !== before.liftId) await tx.lifts.lock(current.liftId);
        const recheck = cannotEndEarly(ctx.now, current);
        if (recheck) return recheck;
        const released = { from: addDaysToDate(today, 1), to: current.activeRange.to };
        const done = await tx.reservations.cancelDays(reservationId, released, { at: ctx.now, by: ctx.actor, reason: "ended_early" });
        if (done.length === 0) return reservationNotActive();
        // 一般讀取放在所有鎖定讀取之後
        const [after, site] = await Promise.all([tx.reservations.findById(reservationId), tx.sites.findById(current.siteId)]);
        if (!after) return reservationNotActive();
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "reservation.ended_early",
          target: { type: "reservation", id: reservationId },
          summary: { ...reservationSummary(current, site, user), days: released, lastDay: today },
        });
        return after;
      });
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome, notifications: [] };
    },

    /**
     * 管理者取消任何人的預約：整段（days 沒有給），或挑其中連續的幾天（days，要在有效的日子裡）。
     * 任何日期都可以（包括過去），不受取消期限限制。取消中間幾天時，這段拆成前後兩段，都是同一位使用者。
     * 取消採軟刪除；推播給預約的使用者本人（取消的是自己的預約時也一樣）。
     */
    async adminCancelReservation(ctx: CommandContext, reservationId: number, days?: DateRange): Promise<CommandResult<AdminCancelOutcome>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const badDays = checkDays(days);
      if (badDays) return fail(badDays);
      // 和 cancelReservation 一樣：交易外先讀以及早回報，交易內鎖住預約再確認一次，和改派、使用者取消互斥
      const before = await store.reservations.findById(reservationId);
      if (!before) return fail(reservationNotFound());
      if (before.status !== "active") return fail(reservationNotActive());
      const user = await store.users.findById(before.userId);
      const outcome = await cancelLocked(ctx, op, user, before, { reason: "manager_cancelled", days });
      if ("code" in outcome) return fail(outcome);
      const { cancelled, lift, site, split } = outcome;
      // 車之後可能換過廠區：通知寫預約當時的廠區；出廠序號用車子現在的
      const notifications = lift ? managerCancelNotifications(cancelled, outcome.days, lift, site) : [];
      return { ok: true, value: { reservation: cancelled, split }, notifications };
    },

    /**
     * 管理者把預約的整段（days 沒有給）或其中連續的幾天（days，要在有效的日子裡）改派到另一台自走車：
     * 任何日期都可以（包括過去），可以是別的廠區的車。新的車要可預約，那幾天每一天都還沒有人預約，否則整個改派不成立。
     * 整段改派時預約編號不變；只改派其中幾天時，那幾天成為新車上的新預約（記成新車所在的廠區），
     * 改派中間幾天時，後面剩下的日子搬到另一筆新的預約，留在原本的車和廠區。
     * 推播給預約的使用者本人，寫出原本和新的廠區、車號（改派的是自己的預約時也一樣）。
     */
    async reassignReservation(
      ctx: CommandContext,
      reservationId: number,
      liftId: number,
      days?: DateRange,
    ): Promise<CommandResult<ReassignOutcome>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const badDays = checkDays(days);
      if (badDays) return fail(badDays);
      // 交易外先讀以及早回報；交易內鎖住預約再確認一次狀態和原本的車，和使用者取消、管理者取消互斥。
      // 新車那幾天有沒有人預約，由唯一性約束把關
      const before = await store.reservations.findById(reservationId);
      if (!before || !before.activeRange) return fail(before ? reservationNotActive() : reservationNotFound());
      const [user, target] = await Promise.all([store.users.findById(before.userId), store.lifts.findById(Number(liftId))]);
      if (!target) return fail(liftNotFound());
      const targetSite = await store.sites.findById(target.siteId);
      if (target.id === before.liftId) return fail(reassignSameLift(target, targetSite));
      if (target.status !== "available") return fail(liftUnavailable(target, targetSite));
      if (target.code === null) return fail(liftPendingCheck(target, targetSite));
      const planned = days ?? before.activeRange;
      const outcome = await (async (): Promise<
        | { reassigned: Reservation; split: Reservation | null; days: DateRange; lift: Lift; site: Site | null; previous: { lift: Lift | null; site: Site | null } }
        | RuleError
      > => {
        try {
          return await store.transaction(async (tx) => {
            // 依上鎖順序：廠區 → 自走車 → 使用者 → 預約，同一種依 id 由小到大；鎖定讀取都在任何一般讀取之前。
            // 改派會改預約日的車和廠區、拆段會新增預約，外鍵檢查要鎖新舊兩台車、兩個廠區和使用者。
            // 上鎖計畫是交易外讀到的預約和新車
            const sites = new Map<number, Site | null>();
            for (const id of ascendingIds([before.siteId, target.siteId])) sites.set(id, await tx.sites.lock(id));
            const lifts = new Map<number, Lift | null>();
            for (const id of ascendingIds([before.liftId, target.id])) lifts.set(id, await tx.lifts.lock(id));
            await tx.users.lock(before.userId);
            const current = lifts.get(target.id);
            if (!current) return liftNotFound();
            const reservation = await tx.reservations.lock(reservationId);
            if (!reservation || !reservation.activeRange) return reservationNotActive();
            // 計畫之後剛好有變動（新車換了廠區、預約被別人改派）：以鎖住後讀到的為準，補鎖（見上鎖順序的說明）
            await lockMissing(tx.sites, [current.siteId, reservation.siteId], [...sites.keys()]);
            await lockMissing(tx.lifts, [reservation.liftId], [...lifts.keys()]);
            const site = sites.get(current.siteId) ?? (await tx.sites.lock(current.siteId));
            if (reservation.liftId === current.id) return reassignSameLift(current, site);
            if (current.status !== "available") return liftUnavailable(current, site);
            if (current.code === null) return liftPendingCheck(current, site);
            const active = reservation.activeRange;
            const range = days ?? active;
            if (range.from < active.from || range.to > active.to) return notWithinActive(active);
            const to = { liftId: current.id, siteId: current.siteId, liftCode: current.code, liftSerialNumber: current.serialNumber };
            const meta = { createdAt: ctx.now, createdBy: ctx.actor };
            let reassigned: Reservation | null;
            let split: Reservation | null = null;
            // 整段改派（範圍裡每一天都還有效）：預約編號不變
            if (range.from === reservation.startDate && range.to === reservation.endDate && reservation.activeDays === dayCount(range)) {
              reassigned = await tx.reservations.reassign(reservationId, to);
            } else {
              reassigned = await tx.reservations.split(reservationId, range, to, meta);
              // 有效的日子永遠連續：改派中間幾天時，後面剩下的日子搬到新的預約，留在原本的車
              if (reassigned && range.from > active.from && range.to < active.to) {
                split = await tx.reservations.split(
                  reservationId,
                  { from: addDaysToDate(range.to, 1), to: reservation.endDate },
                  reservationLiftOf(reservation),
                  meta,
                );
              }
            }
            if (!reassigned) return reservationNotActive();
            // 一般讀取放在所有鎖定讀取之後
            const [prevLift, prevSite] = await Promise.all([tx.lifts.findById(reservation.liftId), tx.sites.findById(reservation.siteId)]);
            // 原本的車以預約記下的車號和出廠序號稱呼
            const beforeSummary = {
              liftId: reservation.liftId,
              liftCode: reservation.liftCode,
              liftSerialNumber: reservation.liftSerialNumber,
              siteId: reservation.siteId,
              siteName: prevSite?.name ?? "",
            };
            const afterSummary = {
              liftId: current.id,
              liftCode: to.liftCode,
              liftSerialNumber: to.liftSerialNumber,
              siteId: current.siteId,
              siteName: site?.name ?? "",
            };
            await tx.auditLog.append({
              occurredAt: ctx.now,
              ...auditActor(op),
              action: "reservation.reassigned",
              target: { type: "reservation", id: reservationId },
              summary: {
                // 和原本一樣以新的車和廠區稱呼這筆改派；原本的車和廠區記在 before
                ...reservationSummary({ ...reservation, ...to }, site, user),
                days: range,
                before: beforeSummary,
                after: afterSummary,
                ...(reassigned.id !== reservationId ? { reassignedReservationId: reassigned.id } : {}),
                ...(split ? { splitReservationId: split.id } : {}),
              },
            });
            return {
              reassigned,
              split,
              days: range,
              lift: current,
              site,
              // 推播裡原本的車用車子現在的出廠序號
              previous: { lift: prevLift, site: prevSite },
            };
          });
        } catch (err) {
          if (!(err instanceof UniqueViolationError)) throw err;
          const held = (await store.reservations.listActiveDays(planned)).filter((d) => d.liftId === target.id);
          const holders = await Promise.all(ascendingIds(held.map((d) => d.userId)).map((id) => store.users.findById(id)));
          return liftTakenOn(labelOf(target, targetSite), held.map((d) => d.date), holders);
        }
      })();
      if ("code" in outcome) return fail(outcome);
      const { previous } = outcome;
      const notifications = previous.lift
        ? reassignNotifications(before, outcome.reassigned, outcome.days, { lift: previous.lift, site: previous.site }, { lift: outcome.lift, site: outcome.site })
        : [];
      return { ok: true, value: { reassigned: outcome.reassigned, split: outcome.split }, notifications };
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
          return liftRetired(lift, site, "不能報修");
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
            liftSerialNumber: lift.serialNumber,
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
            liftCode: lift?.code ?? null,
            liftSerialNumber: lift?.serialNumber ?? "",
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

  /**
   * 未充電回報的回報人：已啟用，而且工種是工務、或角色是管理者以上（canReportUncharged）。
   * 系統管理員不在聊天室裡，不能回報
   */
  async function unchargedReporter(db: Store, ctx: CommandContext): Promise<{ op: ResolvedOperator; reporter: User } | RuleError> {
    if (ctx.actor.type !== "user") return forbidden("只有使用者可以做未充電回報");
    const reporter = await db.users.findById(ctx.actor.userId);
    if (!reporter) return userNotFound();
    if (reporter.status === "pending") return { code: "user_not_active", message: "尚未啟用，請等管理者啟用後再回報" };
    if (reporter.status === "disabled") return { code: "user_not_active", message: "你的帳號已停用，如有需要請聯絡管理者" };
    if (!canReportUncharged(reporter)) return forbidden("只有工種是工務的人或管理者可以做未充電回報");
    const op: ResolvedOperator = { actor: ctx.actor, role: reporter.role, channel: ctx.channel ?? "chat", status: reporter.status, userId: reporter.id };
    return { op, reporter };
  }

  /**
   * 每台車的未充電回報可以記給哪一天（GLOSSARY.md「未充電回報」），由晚到早；往回 UNCHARGED_LOOKBACK_DAYS 天內沒有使用日的車不列出。
   * 使用日是有效的預約日（被取消和提早結束釋出的日子不算）；一台車一天只有一個有效預約日，所以那天的使用者是唯一的。
   * 一定有最近一個使用日；它就是回報日當天、而前一個使用日是別人時，再加上前一個使用日。前一個使用日是同一個人時不再往更早找
   */
  async function candidateDays(db: Store, now: Date): Promise<Map<number, ReservationDay[]>> {
    const today = taipeiDate(now);
    // 每台車最近的兩個使用日；listActiveDays 依日期由早到晚排序
    const recent = new Map<number, ReservationDay[]>();
    for (const day of await db.reservations.listActiveDays(unchargedLookback(now))) {
      recent.set(day.liftId, [day, ...(recent.get(day.liftId) ?? [])].slice(0, 2));
    }
    return new Map(
      [...recent].map(([liftId, [latest, previous]]) => [
        liftId,
        previous && latest.date === today && previous.userId !== latest.userId ? [latest, previous] : [latest],
      ]),
    );
  }

  /**
   * 這台車今天（台灣時間的回報日）有沒有回報成立、還沒撤銷的違規，不管記給誰。認自走車本身，換了車號或廠區也算同一台。
   * 使用日一定在回報日往回 UNCHARGED_LOOKBACK_DAYS 天內，所以只要查這段使用日
   */
  async function reportedToday(db: Store, liftId: number, now: Date): Promise<boolean> {
    const violations = await db.unchargedViolations.list({ liftId, ...unchargedLookback(now), revoked: false });
    return violations.some((v) => isReportedOn(v, taipeiDate(now)));
  }

  /**
   * 未充電回報的對象：可以回報的車（有車號、沒有除役），和可以記給誰（candidateDays）；不能回報時回傳原因。
   * 先檢查今天有沒有人回報過這台車，再找候選人：回報後預約被取消或改派，候選人會變，但同一天還是不能再回報
   */
  async function unchargedPreviewOf(db: Store, liftId: number, now: Date): Promise<UnchargedPreview | RuleError> {
    const lift = await db.lifts.findById(liftId);
    if (!lift || lift.status === "retired" || lift.code === null) return UNCHARGED_LIFT_GONE;
    const site = await db.sites.findById(lift.siteId);
    if (!site) return UNCHARGED_LIFT_GONE;
    if (await reportedToday(db, lift.id, now)) return UNCHARGED_REPORTED_TODAY;
    const candidates: UnchargedCandidate[] = [];
    for (const day of (await candidateDays(db, now)).get(lift.id) ?? []) {
      const user = await db.users.findById(day.userId);
      if (user) candidates.push({ usageDate: day.date, user, reported: await alreadyReported(db, lift.id, day.date) });
    }
    return candidates.length > 0 ? { lift, site, candidates } : NO_RECENT_USAGE;
  }

  /** 這台車這個使用日有沒有未撤銷的違規 */
  async function alreadyReported(db: Store, liftId: number, usageDate: string): Promise<boolean> {
    return (await db.unchargedViolations.list({ liftId, from: usageDate, to: usageDate, revoked: false })).length > 0;
  }

  const unchargedCommands = {
    /**
     * 未充電回報（GLOSSARY.md「違規」）：照確認卡（previewUncharged）上的車、使用日和使用者送出。
     * 鎖住自走車之後才檢查：今天已經有人回報過這台車（不管記給誰、不算已撤銷的）時回覆「這台車今天已經有人回報未充電」，
     * 所以兩個人同時確認（包括選不同的人）也只成立一筆；再重新算一次候選人，送出的使用日和使用者不是其中一個時回覆「資料已變動」；
     * 選的使用日已有未撤銷的違規時回覆「已有人回報」（儲存的唯一性也會把關）。成立時寫操作紀錄，並推播給當事人本月第幾次（當事人已停用時不推播）。
     */
    async reportUncharged(ctx: CommandContext, input: ReportUnchargedInput): Promise<CommandResult<UnchargedReported>> {
      const who = await unchargedReporter(store, ctx);
      if ("code" in who) return fail(who);
      const { op, reporter } = who;
      // 上鎖計畫（見 lockMissing）：取消、提早結束、改派、設成維修中都會先鎖住那台車，
      // 所以先依「廠區 → 自走車 → 使用者」的順序鎖住，再讀那台車的預約日，確認時才不會記到正在被取消的日子
      const planned = await store.lifts.findById(Number(input.liftId));
      if (!planned) return fail(UNCHARGED_LIFT_GONE);
      const userIds = [reporter.id, Number(input.userId)].filter((id) => Number.isInteger(id) && id > 0);
      let outcome: (UnchargedReported & { target: Pick<UnchargedPreview, "lift" | "site"> & UnchargedCandidate }) | RuleError;
      try {
        outcome = await store.transaction(async (tx) => {
          await tx.sites.lock(planned.siteId);
          const current = await tx.lifts.lock(planned.id);
          if (current && current.siteId !== planned.siteId) await tx.sites.lock(current.siteId);
          for (const id of ascendingIds(userIds)) await tx.users.lock(id);
          const preview = await unchargedPreviewOf(tx, Number(input.liftId), ctx.now);
          // 確認卡出現時還有使用紀錄，現在沒有了，是資料變動
          if ("code" in preview) return preview.code === "no_recent_usage" ? UNCHARGED_CHANGED : preview;
          const chosen = preview.candidates.find((c) => c.usageDate === input.usageDate && c.user.id === Number(input.userId));
          if (!chosen) return UNCHARGED_CHANGED;
          if (chosen.reported) return UNCHARGED_ALREADY_REPORTED;
          const target = { lift: preview.lift, site: preview.site, ...chosen };
          const violation = await tx.unchargedViolations.insert({
            liftId: target.lift.id,
            siteId: target.site.id,
            liftCode: target.lift.code!,
            usageDate: target.usageDate,
            userId: target.user.id,
            reporterId: reporter.id,
            reportedAt: ctx.now,
          });
          const month = monthRangeOf(target.usageDate);
          const monthCount = (await tx.unchargedViolations.list({ userId: target.user.id, ...month, revoked: false })).length;
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: "uncharged.reported",
            target: { type: "uncharged_violation", id: violation.id },
            summary: {
              liftId: target.lift.id,
              liftCode: violation.liftCode,
              liftSerialNumber: target.lift.serialNumber,
              siteId: target.site.id,
              siteName: target.site.name,
              usageDate: target.usageDate,
              userId: target.user.id,
              userName: target.user.name,
            },
          });
          return { violation, monthCount, target };
        });
      } catch (err) {
        // 另一個人同時確認、先成立了
        if (err instanceof UniqueViolationError && err.field === "liftUsageDate") return fail(UNCHARGED_ALREADY_REPORTED);
        throw err;
      }
      if ("code" in outcome) return fail(outcome);
      const { violation, monthCount, target } = outcome;
      const notifications: Notification[] =
        target.user.status === "disabled"
          ? []
          : [
              {
                userId: target.user.id,
                kind: "uncharged.recorded",
                usageDate: violation.usageDate,
                lift: notifiedLift(target.lift, target.site),
                monthCount,
              },
            ];
      return { ok: true, value: { violation, monthCount }, notifications };
    },

    /**
     * 管理者、最高管理者、系統管理員撤銷一筆記錯的未充電違規（GLOSSARY.md「未充電違規」），原因必填。
     * 和其他管理動作一樣，管理者只能處理角色為使用者的人（cannotManage）；誰都不能撤銷自己的違規。
     * 撤銷不能復原，已撤銷的再撤銷一次回覆「已經撤銷過了」；撤銷後不算進違規次數，同一台車在同一個回報日、同一個使用日都可以重新回報成立，次數不限。
     * 寫操作紀錄，並推播給當事人使用日、車、原因和本月目前的次數（當事人已停用時不推播）。
     */
    async revokeUncharged(ctx: CommandContext, violationId: number, input: RevokeUnchargedInput): Promise<CommandResult<UnchargedRevoked>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const reason = String(input?.reason ?? "").trim();
      if (!reason) return fail(invalid("請填寫撤銷的原因"));
      if ([...reason].length > UNCHARGED_REVOKE_REASON_MAX_LENGTH) return fail(invalid(`撤銷的原因最多 ${UNCHARGED_REVOKE_REASON_MAX_LENGTH} 個字`));
      // 違規的車、使用日和使用者建立後不會改變，可以在交易外先讀；撤銷的並發由 revoke 的條件把關
      const before = await store.unchargedViolations.findById(Number(violationId));
      if (!before) return fail(UNCHARGED_NOT_FOUND);
      if (before.revokedAt !== null) return fail(UNCHARGED_ALREADY_REVOKED);
      const [lift, site, violator] = await Promise.all([
        store.lifts.findById(before.liftId),
        store.sites.findById(before.siteId),
        store.users.findById(before.userId),
      ]);
      if (violator) {
        if (ctx.actor.type === "user" && ctx.actor.userId === violator.id) return fail(forbidden("不能撤銷自己的違規"));
        const denied = cannotManage(op, violator);
        if (denied) return fail(denied);
      }
      const outcome = await store.transaction(async (tx) => {
        // 先鎖住當事人：未充電回報也先鎖住當事人才計數，兩邊輪流算次數，推播的次數才不會漏算另一邊的變動
        await tx.users.lock(before.userId);
        const violation = await tx.unchargedViolations.revoke(before.id, { at: ctx.now, by: ctx.actor, reason });
        if (!violation) return null;
        const monthCount = (await tx.unchargedViolations.list({ userId: violation.userId, ...monthRangeOf(violation.usageDate), revoked: false })).length;
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "uncharged.revoked",
          target: { type: "uncharged_violation", id: violation.id },
          summary: {
            liftId: violation.liftId,
            liftCode: violation.liftCode,
            liftSerialNumber: lift?.serialNumber ?? "",
            siteId: violation.siteId,
            siteName: site?.name ?? "",
            usageDate: violation.usageDate,
            userId: violation.userId,
            userName: violator?.name ?? "",
            reason,
          },
        });
        return { violation, monthCount };
      });
      if (!outcome) return fail(UNCHARGED_ALREADY_REVOKED);
      const { violation, monthCount } = outcome;
      const notifications: Notification[] =
        !violator || violator.status === "disabled"
          ? []
          : [
              {
                userId: violator.id,
                kind: "uncharged.revoked",
                usageDate: violation.usageDate,
                lift: { id: violation.liftId, serialNumber: lift?.serialNumber ?? "", name: lift?.name ?? "", siteName: site?.name ?? "" },
                reason,
                monthCount,
              },
            ];
      return { ok: true, value: { violation, monthCount }, notifications };
    },

    /**
     * 標記罰款收訖（GLOSSARY.md「罰款收訖」）：管理者、最高管理者、系統管理員記錄某人某月的未充電罰款已經收到，備註選填，不記金額。
     * 只有那個月的違規次數（不算已撤銷的）達 UNCHARGED_MONTHLY_LIMIT 次以上才能標記；同一人同一月已有有效的標記時不能重複標記
     * （兩個人同時標記也只成立一筆，由儲存的唯一性把關）。管理對象的限制和撤銷違規相同（cannotManage），也不能標記自己的。
     * 寫操作紀錄，不推播；當事人在平台首頁看到本月和上個月的「罰款已收訖」。
     */
    async markFineReceived(ctx: CommandContext, input: MarkFineInput): Promise<CommandResult<UnchargedFine>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const month = String(input?.month ?? "");
      if (!isMonthString(month)) return fail(invalid("月份格式不對"));
      const note = String(input?.note ?? "").trim();
      if ([...note].length > UNCHARGED_FINE_TEXT_MAX_LENGTH) return fail(invalid(`備註最多 ${UNCHARGED_FINE_TEXT_MAX_LENGTH} 個字`));
      const target = await store.users.findById(Number(input?.userId));
      if (!target) return fail(userNotFound());
      if (ctx.actor.type === "user" && ctx.actor.userId === target.id) return fail(forbidden("不能標記自己的罰款收訖"));
      const denied = cannotManage(op, target);
      if (denied) return fail(denied);
      let outcome: UnchargedFine | RuleError;
      try {
        outcome = await store.transaction(async (tx) => {
          // 先鎖住當事人：未充電回報、撤銷違規也先鎖住當事人才計數，次數才不會在標記的同時被改掉
          await tx.users.lock(target.id);
          const monthCount = (await tx.unchargedViolations.list({ userId: target.id, ...monthRangeOf(`${month}-01`), revoked: false })).length;
          if (monthCount < UNCHARGED_MONTHLY_LIMIT) return FINE_BELOW_LIMIT;
          const fine = await tx.unchargedFines.insert({ userId: target.id, month, note, markedAt: ctx.now, markedBy: ctx.actor });
          await tx.auditLog.append({
            occurredAt: ctx.now,
            ...auditActor(op),
            action: "uncharged.fine_received",
            target: { type: "uncharged_fine", id: fine.id },
            summary: { userId: target.id, userName: target.name, month, monthCount, note },
          });
          return fine;
        });
      } catch (err) {
        if (err instanceof UniqueViolationError && err.field === "userMonth") {
          return fail({ code: "fine_already_received", message: `${target.name} ${formatMonthLabel(month)}的罰款已經標記收訖了` });
        }
        throw err;
      }
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome, notifications: [] };
    },

    /**
     * 取消按錯的罰款收訖標記，原因必填；管理對象的限制和標記相同。取消後同一人同一月可以重新標記。
     * 已取消的、找不到的回覆「已經取消了，或找不到」。寫操作紀錄，不推播
     */
    async cancelFineReceived(ctx: CommandContext, fineId: number, input: CancelFineInput): Promise<CommandResult<UnchargedFine>> {
      const op = await authorize(ctx, "platform.manage");
      if ("code" in op) return fail(op);
      const reason = String(input?.reason ?? "").trim();
      if (!reason) return fail(invalid("請填寫取消的原因"));
      if ([...reason].length > UNCHARGED_FINE_TEXT_MAX_LENGTH) return fail(invalid(`取消的原因最多 ${UNCHARGED_FINE_TEXT_MAX_LENGTH} 個字`));
      // 標記的使用者和月份建立後不會改變，可以在交易外先讀；取消的並發由 cancel 的條件把關
      const before = await store.unchargedFines.findById(Number(fineId));
      if (!before || before.cancelledAt !== null) return fail(FINE_NOT_FOUND);
      const target = await store.users.findById(before.userId);
      if (target) {
        if (ctx.actor.type === "user" && ctx.actor.userId === target.id) return fail(forbidden("不能取消自己的罰款收訖"));
        const denied = cannotManage(op, target);
        if (denied) return fail(denied);
      }
      const fine = await store.transaction(async (tx) => {
        const cancelled = await tx.unchargedFines.cancel(before.id, { at: ctx.now, by: ctx.actor, reason });
        if (!cancelled) return null;
        await tx.auditLog.append({
          occurredAt: ctx.now,
          ...auditActor(op),
          action: "uncharged.fine_cancelled",
          target: { type: "uncharged_fine", id: cancelled.id },
          summary: { userId: cancelled.userId, userName: target?.name ?? "", month: cancelled.month, note: cancelled.note, reason },
        });
        return cancelled;
      });
      if (!fine) return fail(FINE_NOT_FOUND);
      return { ok: true, value: fine, notifications: [] };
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
   * 使用者預約前的檢查：日期範圍可以預約、使用者已啟用、自走車可預約、範圍裡每一天都沒有衝突。
   * 預約指令和「先問備註、再建立預約」的聊天室流程共用；真正建立時仍會在交易裡再確認一次。
   */
  async function precheckReserve(
    ctx: CommandContext,
    input: Pick<ReserveInput, "liftId" | "startDate" | "endDate">,
  ): Promise<{ op: ResolvedOperator; userId: number; user: User; lift: Lift; site: Site | null; range: DateRange } | RuleError> {
    if (ctx.actor.type !== "user") return { code: "forbidden", message: "只有使用者可以替自己預約" };
    const userId = ctx.actor.userId;
    const range = { from: input.startDate, to: input.endDate };
    const badRange = checkUserReservableRange(ctx.now, range);
    if (badRange) return badRange;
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
    if (lift.code === null) return liftPendingCheck(lift, site);
    // 先查一次給出清楚的原因；並發時仍由儲存的唯一性約束把關
    const conflict = await describeConflict(range, lift, userId);
    if (conflict) return conflict;
    return { op, userId, user, lift, site, range };
  }

  /**
   * 範圍裡有哪幾天這台車訂不到：那天已被別人預約，或這個人那天已經預約了這台車。
   * 有卡住的日子時回傳 lift_taken，blockedDates 是所有卡住的日子。同一個人那天預約了別台車不算卡住（ADR-0003）。
   * who 是訊息裡稱呼這個人的方式：使用者自己預約時是「你」，管理者補登時是他的名字。
   */
  async function describeConflict(range: DateRange, lift: Lift, userId: number, who = "你"): Promise<RuleError | null> {
    const days = (await store.reservations.listActiveDays(range)).filter((d) => d.liftId === lift.id);
    if (days.length === 0) return null;
    const label = labelOf(lift, await store.sites.findById(lift.siteId));
    const takenByOthers = days.filter((d) => d.userId !== userId);
    const mine = days.filter((d) => d.userId === userId);
    const parts: string[] = [];
    if (takenByOthers.length > 0) {
      const holders = await Promise.all(ascendingIds(takenByOthers.map((d) => d.userId)).map((id) => store.users.findById(id)));
      parts.push(liftTakenOn(label, takenByOthers.map((d) => d.date), holders).message);
    }
    if (mine.length > 0) parts.push(`${who}在 ${formatDatesLabel(mine.map((d) => d.date))}已經預約了自走車 ${label}`);
    return { code: "lift_taken", message: parts.join("；"), blockedDates: [...new Set(days.map((d) => d.date))].sort() };
  }

  /** 預約附上預約人目前的名字、電話和工種 */
  function viewOf(reservation: Reservation, holder: User | null | undefined): ReservationView {
    return { ...reservation, userName: holder?.name ?? "", userPhone: holder?.phone ?? null, userTrade: holder?.trade ?? null };
  }

  /** 依開始日、再依 id 排序 */
  function compareReservations(a: Reservation, b: Reservation): number {
    return a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : a.id - b.id;
  }

  /**
   * from 到 to（含）的車況：每台未除役的自走車，每一天的狀態與預約人。
   * 依廠區名稱、同廠區內依出廠序號自然排序（序號相同時依新增順序）；給了 siteId 時只列出那個廠區的車。includeRetired 只給車況表用：也列出已除役的車（只有當天的預約有意義，狀態不能拿來判斷能不能預約）。sites 是全部廠區（依名稱排序），lookups 是這次查到的全部使用者、自走車和廠區。
   */
  async function liftDays(
    from: string,
    to: string,
    { siteId, includeRetired = false }: { siteId?: number; includeRetired?: boolean } = {},
  ): Promise<{ dates: string[]; rows: { lift: Lift; site: Site; days: LiftDay[] }[]; sites: Site[]; lookups: AuditLookups }> {
    const [sites, lifts, days, reservations, users] = await Promise.all([
      store.sites.list(),
      store.lifts.list(),
      store.reservations.listActiveDays({ from, to }),
      store.reservations.list({ from, to }),
      store.users.list(),
    ]);
    const byUserId = new Map(users.map((u) => [u.id, u]));
    const order = bySiteAndSerial(sites);
    const sitesById = new Map(sites.map((s) => [s.id, s]));
    const reservationsById = new Map(reservations.map((r) => [r.id, r]));
    const held = new Map(days.map((d) => [`${d.liftId}:${d.date}`, reservationsById.get(d.reservationId)]));
    const dates = datesOf({ from, to });
    const rows = lifts
      .filter((lift) => (includeRetired || lift.status !== "retired") && (siteId === undefined || lift.siteId === siteId))
      .flatMap((lift) => {
        const site = sitesById.get(lift.siteId);
        return site ? [{ lift, site }] : [];
      })
      .sort((a, b) => order(a.site.id, a.lift, b.site.id, b.lift))
      .map(({ lift, site }) => ({
        lift,
        site,
        days: dates.map((date): LiftDay => {
          const r = held.get(`${lift.id}:${date}`);
          // 預約人的名字、電話和工種一律帶出使用者目前的資料，不存在預約上
          const reservation: ReservationView | null = r ? viewOf(r, byUserId.get(r.userId)) : null;
          // 進場檢查中（還沒有車號）的車不能預約；萬一還有預約（例如換廠區以前的），照樣顯示預約
          const state: LiftDayState =
            lift.status === "maintenance" ? "maintenance" : r ? "reserved" : lift.code === null ? "pending_check" : "available";
          return { lift, site, state, reservation };
        }),
      }));
    return { dates, rows, sites, lookups: { users: byUserId, lifts: new Map(lifts.map((l) => [l.id, l])), sites: sitesById } };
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

  /**
   * 這些預約各自最近一次的 LINE 通知（key 是預約 id）。讀取失敗時當作沒有紀錄，只寫進伺服器記錄：
   * 取消、改派成立之後也會查預約列表，不能因為通知紀錄讀不到就讓已經成立的操作看起來失敗。
   */
  async function latestNotifications(reservationIds: number[]): Promise<Map<number, ReservationNotification>> {
    try {
      return new Map((await store.reservationNotifications.latest(reservationIds)).map((n) => [n.reservationId, n]));
    } catch (err) {
      console.error("[reservation] 讀取 LINE 通知紀錄失敗", err);
      return new Map();
    }
  }

  /**
   * 這些預約的來源（見 ReservationOrigin）和改派經過（見 ReassignmentHistory）。來源預約和操作紀錄各用一次查詢取得，
   * 來源不在目前的篩選範圍裡時也追得到。讀取失敗時當作沒有改派過，來源只看 splitFromId，錯誤只寫進伺服器記錄，理由同 latestNotifications。
   */
  async function reassignmentsOf(
    reservations: readonly Reservation[],
    lookups: AuditLookups,
  ): Promise<(reservation: Reservation) => Pick<ReservationListItem, "origin" | "reassignments">> {
    try {
      const sources = await store.reservations.splitSources(reservations.map((r) => r.id));
      const historyOf = reassignmentHistory(sources, await store.auditLog.list({ reservationIds: sources.map((s) => s.id) }));
      const newestFirst = (entries: AuditEntry[]) => entries.map((e) => describeReassignment(e, lookups)).reverse();
      return ({ id }) => {
        const { origin, moved, movedOut } = historyOf(id);
        return { origin, reassignments: { moved: newestFirst(moved), movedOut: newestFirst(movedOut) } };
      };
    } catch (err) {
      console.error("[reservation] 讀取改派經過失敗", err);
      return (reservation) => ({ origin: originWithoutEntry(reservation), reassignments: { moved: [], movedOut: [] } });
    }
  }

  const queries = {
    /** 某一天每台未除役自走車的車況，依廠區名稱、再依出廠序號（自然排序）排序；可以只看某個廠區 */
    async dayStatus(date: string, filter: { siteId?: number } = {}): Promise<LiftDay[]> {
      const { rows } = await liftDays(date, date, { siteId: filter.siteId });
      return rows.map((r) => r.days[0]);
    },

    /**
     * 車況表：自走車 × 從 startDate 起 BOARD_PAGE_DAYS 天，依廠區分組；可以只看某個廠區（依那一列的廠區，不是車子現在的廠區）。
     * startDate 沒有給、無效或太晚時見 boardWindow；過去的日子怎麼顯示、換過廠區和已除役的車怎麼列見 boardCellState 和 boardRowsOf。
     * 每筆預約附上最近一次的 LINE 通知和改派經過，整段一起取得，不逐格、逐筆查；讀不到時留白，不影響車況表。
     */
    async board(now: Date, filter: { siteId?: number; startDate?: string } = {}): Promise<Board> {
      const today = taipeiDate(now);
      const lastStart = boardLastStart(now);
      const { from, to } = boardWindow(now, filter.startDate);
      // 換過廠區的車也要列在舊廠區，所以先查全部的車，排好列之後才依廠區篩選
      const { dates, rows: lifts, sites, lookups } = await liftDays(from, to, { includeRetired: true });
      const pastDays = dates.filter((d) => d < today).length;
      const order = bySiteAndSerial(sites);
      const sitesById = new Map(sites.map((s) => [s.id, s]));
      const rows = lifts
        .flatMap((row) => boardRowsOf(row, pastDays, sitesById))
        .filter((row) => filter.siteId === undefined || row.site.id === filter.siteId)
        // 舊廠區和已除役的列也依那一列的廠區、車子現在的出廠序號一起排
        .sort((a, b) => order(a.site.id, a.lift, b.site.id, b.lift));
      const reservations = new Map(rows.flatMap((row) => row.cells.flatMap((d) => (d.reservation ? [[d.reservation.id, d.reservation]] : []))));
      const [notificationById, reassignments] = await Promise.all([
        latestNotifications([...reservations.keys()]),
        reassignmentsOf([...reservations.values()], lookups),
      ]);
      return {
        dates,
        lastStart,
        hasNext: to < lastStart,
        rows: rows.map((row) => ({
          ...row,
          cells: row.cells.map(({ state, reservation, elsewhereSiteName }, i) => ({
            date: dates[i],
            state,
            canReserve: state === "available",
            // 已除役的車整排只能看
            canManage: state === "reserved" && row.lift.status !== "retired",
            reservation: reservation && {
              ...reservation,
              lastNotification: notificationById.get(reservation.id) ?? null,
              reassignments: reassignments(reservation).reassignments,
            },
            elsewhereSiteName,
          })),
        })),
      };
    },

    /**
     * 我的預約：某位使用者台灣時間今天起還有有效日子的預約，依開始日排序；附上現在能不能整段取消、能不能提早結束。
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
        return lift && site
          ? [{ reservation, lift, site, cancellable: userCanCancel(now, reservation), endableEarly: userCanEndEarly(now, reservation) }]
          : [];
      });
    },

    /**
     * 使用者自己的一筆預約和它的每一天（含已取消的，依日期排序）；找不到或不是他的時是 null。
     * 給聊天室說明舊收據、舊卡片上的按鈕為什麼不能用了（已結束、已取消、已提早結束、已改派）。
     */
    async userReservation(userId: number, reservationId: number): Promise<{ reservation: Reservation; days: ReservationDay[] } | null> {
      const reservation = await store.reservations.findById(reservationId);
      if (!reservation || reservation.userId !== userId) return null;
      return { reservation, days: await store.reservations.days(reservationId) };
    },

    /**
     * 使用者現在能不能預約這台車的這段日期；可以時回傳 null，不行時回傳原因（含卡住的日期）。
     * 給聊天室在問「要加備註嗎？」之前先擋下注定失敗的預約；不會建立預約。
     */
    async checkReserve(ctx: CommandContext, input: Pick<ReserveInput, "liftId" | "startDate" | "endDate">): Promise<RuleError | null> {
      const checked = await precheckReserve(ctx, input);
      return "code" in checked ? checked : null;
    },

    /** 某一天可以預約的自走車：沒有被預約，不在維修中或已除役，也不是進場檢查中；可以只看某個廠區 */
    async availableLifts(date: string, filter: { siteId?: number } = {}): Promise<Lift[]> {
      return (await queries.dayStatus(date, filter)).filter((d) => d.state === "available").map((d) => d.lift);
    },

    /**
     * 某段日期（含頭尾）整段都可以預約的車，給選車卡片用：排除範圍裡任何一天被預約的車、維修中、已除役和進場檢查中的車；
     * 有待處理報修的車照樣列出，帶上待處理的件數。依廠區名稱、再依出廠序號（自然排序）排序；可以只看某個廠區。
     * 日期格式不對或結束日早於開始日時是空陣列。
     */
    async availableLiftsForRange(range: DateRange, filter: { siteId?: number } = {}): Promise<RangeAvailableLift[]> {
      if (!isDateString(range.from) || !isDateString(range.to) || range.to < range.from) return [];
      const [{ rows }, openRepairs] = await Promise.all([liftDays(range.from, range.to, { siteId: filter.siteId }), queries.openRepairCounts()]);
      return rows
        .filter((row) => row.days.every((d) => d.state === "available"))
        .map(({ lift, site }) => ({ lift, site, openRepairs: openRepairs[lift.id] ?? 0 }));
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
     * 每位使用者的預約天數（只列出有有效日子的人）：本月（台灣時間）和累計，照有效的天數算，
     * 每台車各自算（同一天預約 3 台算 3 天，ADR-0003），取消和提早結束釋出的日子不算。本月是日期落在台灣時間本月 1 日到月底的天數，包含本月還沒到的日期。
     */
    async reservationDayCounts(now: Date): Promise<Record<number, ReservationDayCount>> {
      const month = taipeiDate(now).slice(0, 7);
      const counts: Record<number, ReservationDayCount> = {};
      for (const r of await store.reservations.listActiveDays({ from: FIRST_DATE, to: LAST_DATE })) {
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

    /** 所有自走車（含已除役的），依廠區的順序、同廠區內依出廠序號自然排序，序號相同時依新增順序；平台的下拉選單照這個順序 */
    async listLifts(): Promise<Lift[]> {
      const [lifts, sites] = await Promise.all([store.lifts.list(), store.sites.list()]);
      const order = bySiteAndSerial(sites);
      return lifts.sort((a, b) => order(a.siteId, a, b.siteId, b));
    },

    /**
     * 每台自走車台灣時間今天起還有有效日子的預約筆數（只列出有預約的車）。
     * 管理者把車設成維修中或除役之前，先知道會影響幾筆。
     */
    async upcomingReservationCounts(now: Date): Promise<Record<number, number>> {
      const days = await store.reservations.listActiveDays({ from: taipeiDate(now), to: LAST_DATE });
      const byLift = new Map<number, Set<number>>();
      for (const d of days) byLift.set(d.liftId, (byLift.get(d.liftId) ?? new Set()).add(d.reservationId));
      return Object.fromEntries([...byLift].map(([liftId, ids]) => [liftId, ids.size]));
    },

    async findLift(id: number): Promise<Lift | null> {
      return store.lifts.findById(id);
    },

    /**
     * 未充電回報的確認卡：回報人可以回報時，算出這台車可以記給誰（一個或兩個候選人）。
     * 今天已經有人回報過這台車時回覆「這台車今天已經有人回報未充電」，全部候選人的使用日都已有人回報時回覆「已有人回報」。真正成立時（reportUncharged）會在交易裡再算一次
     */
    async previewUncharged(ctx: CommandContext, liftId: number): Promise<{ ok: true; value: UnchargedPreview } | { ok: false; error: RuleError }> {
      const who = await unchargedReporter(store, ctx);
      if ("code" in who) return fail(who);
      const preview = await unchargedPreviewOf(store, Number(liftId), ctx.now);
      if ("code" in preview) return fail(preview);
      if (preview.candidates.every((c) => c.reported)) return fail(UNCHARGED_ALREADY_REPORTED);
      return { ok: true, value: preview };
    },

    /** 未充電回報的選車列表要標成「已回報」的車：今天已經有人回報過，或全部候選人（見 previewUncharged）的使用日都已有未撤銷的違規；依 id 排序 */
    async reportedUnchargedLiftIds(now: Date): Promise<number[]> {
      const [candidates, violations] = await Promise.all([
        candidateDays(store, now),
        store.unchargedViolations.list({ ...unchargedLookback(now), revoked: false }),
      ]);
      const today = taipeiDate(now);
      const reportedDays = new Set(violations.map((v) => `${v.liftId} ${v.usageDate}`));
      const allReported = [...candidates].filter(([liftId, days]) => days.every((d) => reportedDays.has(`${liftId} ${d.date}`)));
      return ascendingIds([...violations.filter((v) => isReportedOn(v, today)).map((v) => v.liftId), ...allReported.map(([liftId]) => liftId)]);
    },

    /**
     * 某月（YYYY-MM）的未充電違規：每一筆（含已撤銷的，依使用日排序）和每人的違規次數（不算已撤銷的；
     * 依次數由多到少、再依名字），以及每人那個月有效的罰款收訖標記（有標記的人次數是 0 也列出）。違規算在使用日所在的月份。月份格式不對時丟出錯誤
     */
    async unchargedMonth(month: string): Promise<UnchargedMonthReport> {
      if (!isMonthString(month)) throw new Error(`月份格式不對：${month}`);
      const range = monthRangeOf(`${month}-01`);
      const [violations, fines, users, lifts, sites] = await Promise.all([
        store.unchargedViolations.list(range),
        store.unchargedFines.list({ month, cancelled: false }),
        store.users.list(),
        store.lifts.list(),
        store.sites.list(),
      ]);
      const usersById = new Map(users.map((u) => [u.id, u]));
      const liftsById = new Map(lifts.map((l) => [l.id, l]));
      const sitesById = new Map(sites.map((s) => [s.id, s]));
      const views: UnchargedViolationView[] = violations.map((v) => ({
        ...v,
        status: v.revokedAt === null ? "active" : "revoked",
        siteName: sitesById.get(v.siteId)?.name ?? "",
        liftName: liftsById.get(v.liftId)?.name ?? "",
        serialNumber: liftsById.get(v.liftId)?.serialNumber ?? "",
        userName: usersById.get(v.userId)?.name ?? "",
        userDisabled: usersById.get(v.userId)?.status === "disabled",
        reporterName: usersById.get(v.reporterId)?.name ?? "",
        revokerName: v.revokedBy === null ? null : v.revokedBy.type === "admin" ? ACTOR_ROLE_LABEL.system_admin : (usersById.get(v.revokedBy.userId)?.name ?? ""),
      }));
      const counts = violationCounts(violations);
      // 有收訖標記的人也列出來：標記後違規被撤銷、次數不到 3 次（甚至 0 次）時，標記照樣保留
      const finesByUser = new Map(fines.map((f) => [f.userId, f]));
      for (const userId of finesByUser.keys()) if (!counts.has(userId)) counts.set(userId, 0);
      const fineView = (f: UnchargedFine | undefined): UnchargedFineView | null =>
        f
          ? {
              id: f.id,
              markedAt: f.markedAt,
              markerName: f.markedBy.type === "admin" ? ACTOR_ROLE_LABEL.system_admin : (usersById.get(f.markedBy.userId)?.name ?? ""),
              note: f.note,
            }
          : null;
      const perUser = [...counts].map(([userId, count]) => ({
        userId,
        userName: usersById.get(userId)?.name ?? "",
        count,
        reachedLimit: count >= UNCHARGED_MONTHLY_LIMIT,
        fine: fineView(finesByUser.get(userId)),
      }));
      perUser.sort((a, b) => b.count - a.count || a.userName.localeCompare(b.userName, "zh-Hant") || a.userId - b.userId);
      return { month, violations: views, users: perUser };
    },

    /**
     * 上個月和本月（台灣時間）各有幾人違規次數達 UNCHARGED_MONTHLY_LIMIT 以上、還沒標記罰款收訖，
     * 和 unchargedMonth 裡 reachedLimit 而且沒有 fine 的人數相同（已停用的人和管理者都算）。
     * 後台每一頁的選單都會查，所以只讀這兩個月的違規和收訖標記
     */
    async outstandingFineCounts(now: Date): Promise<OutstandingFineCounts> {
      const month = taipeiMonth(now);
      const previous = previousMonth(month);
      const [violations, previousFines, fines] = await Promise.all([
        store.unchargedViolations.list({ from: `${previous}-01`, to: monthRangeOf(`${month}-01`).to, revoked: false }),
        store.unchargedFines.list({ month: previous, cancelled: false }),
        store.unchargedFines.list({ month, cancelled: false }),
      ]);
      const outstanding = (m: string, received: UnchargedFine[]) => {
        const paid = new Set(received.map((f) => f.userId));
        const counts = violationCounts(violations.filter((v) => v.usageDate.startsWith(m)));
        return { month: m, people: [...counts].filter(([userId, count]) => count >= UNCHARGED_MONTHLY_LIMIT && !paid.has(userId)).length };
      };
      return { lastMonth: outstanding(previous, previousFines), thisMonth: outstanding(month, fines) };
    },

    /**
     * 某位使用者某月（YYYY-MM）的未充電違規：只有本人的、未撤銷的，依使用日排序；每一筆帶出車子現在的出廠序號；count 是筆數；fineReceived 是那個月有沒有有效的罰款收訖標記。
     * 違規算在使用日所在的月份。月份格式不對時丟出錯誤
     */
    async userUnchargedMonth(userId: number, month: string): Promise<UserUnchargedMonth> {
      if (!isMonthString(month)) throw new Error(`月份格式不對：${month}`);
      const [violations, sites, lifts, fines] = await Promise.all([
        store.unchargedViolations.list({ ...monthRangeOf(`${month}-01`), userId, revoked: false }),
        store.sites.list(),
        store.lifts.list(),
        store.unchargedFines.list({ userId, month, cancelled: false }),
      ]);
      const sitesById = new Map(sites.map((s) => [s.id, s]));
      const liftsById = new Map(lifts.map((l) => [l.id, l]));
      return {
        month,
        count: violations.length,
        violations: violations.map((v) => ({
          ...v,
          siteName: sitesById.get(v.siteId)?.name ?? "",
          serialNumber: liftsById.get(v.liftId)?.serialNumber ?? "",
        })),
        fineReceived: fines.length > 0,
      };
    },

    /** 報修清單：可以依狀態、報修當時的廠區篩選；依報修時間由新到舊 */
    async listRepairs(filter: { status?: RepairStatus; siteId?: number } = {}): Promise<RepairReportView[]> {
      return repairViews(await store.repairReports.list(filter));
    },

    /** 待處理報修的件數（導覽列顯示） */
    async countOpenRepairs(): Promise<number> {
      return (await store.repairReports.list({ status: "open" })).length;
    },

    /** 每台有待處理報修的自走車的待處理件數（只列出有報修的車）；車況表和 LINE 選車卡片用來標示 */
    async openRepairCounts(): Promise<Record<number, number>> {
      const counts: Record<number, number> = {};
      for (const r of await store.repairReports.list({ status: "open" })) counts[r.liftId] = (counts[r.liftId] ?? 0) + 1;
      return counts;
    },

    /**
     * 預約管理頁：依日期範圍（和預約的範圍有重疊就列出）、預約當時的廠區、自走車、使用者篩選，包含已取消的預約；
     * 依建立時間由新到舊、再依 id 由大到小排序（已取消的也一樣），最多 RESERVATION_LIST_PAGE_SIZE 筆（留下最新建立的），
     * 符合的預約比這更多時 truncated 為 true。
     * 格式不對的日期忽略。使用者、自走車、廠區顯示目前的名字。
     * 每筆附上最近一次的 LINE 通知，整頁用一次查詢取得；讀不到時留白，不影響列表。
     * 每筆附上來源和改派經過，整頁一起取得；讀不到時改派經過同樣留白，拆段產生的預約一律當作拆出。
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
      const page = reservations.slice(0, RESERVATION_LIST_PAGE_SIZE);
      const pageIds = page.map((r) => r.id);
      const [notificationById, reassignments] = await Promise.all([
        latestNotifications(pageIds),
        reassignmentsOf(page, { users: usersById, lifts: liftsById, sites: sitesById }),
      ]);
      const rows = page.flatMap((reservation): ReservationListItem[] => {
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
            lastNotification: notificationById.get(reservation.id) ?? null,
            ...reassignments(reservation),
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

  return { commands: { ...siteCommands, ...commands, ...userCommands, ...adminUserCommands, ...reservationCommands, ...cancelCommands, ...repairCommands, ...unchargedCommands, ...auditCommands }, queries };
}

export type ReservationRules = ReturnType<typeof createReservationRules>;
