// 預約管理頁和車況表的畫面資料：把規則模組的結果轉成瀏覽器用得到的欄位。純函式，不讀資料庫。

import { addDaysToDate, formatDatesLabel, formatShortRangeLabel, formatTaipeiShortDateTime, isDateString } from "@/lib/taipei-time";
import { endDateWindow } from "@/reservation/reservation-days";
import { reserveNotificationDecision, type ReserveNotificationSkipReason } from "@/reservation/reserve-notification";
import type { ManagedReservation, UserOption } from "./reservation-dialogs";
import { liftCodeLabel, liftSerialLabel, RESERVATION_MAX_DAYS, type DateRange, type Lift, type Reservation, type ReservationListItem, type ReservationNotification, type ReservationOrigin, type RuleError, type Site, type Reassignment, type ReassignmentHistory } from "@/reservation/types";

/** 列表上的狀態：有效、提早結束（使用者提早結束過，還有有效的日子）、已取消（每一天都取消了） */
export type ReservationRowStatus = "active" | "ended_early" | "cancelled";

/** 列表上每種狀態的名稱和標籤顏色 */
export const RESERVATION_ROW_STATUS: Record<ReservationRowStatus, { label: string; color: string }> = {
  active: { label: "有效", color: "blue" },
  ended_early: { label: "提早結束", color: "orange" },
  cancelled: { label: "已取消", color: "default" },
};

/** 預約列表的一列：一段預約一列 */
export type ReservationRow = {
  id: number;
  /** 開始日和結束日（只有一天時相同），包含已取消、已釋出的日子 */
  date: string;
  endDate: string;
  /** 有效的日子和天數；每一天都取消時是 null 和 0 */
  activeFrom: string | null;
  activeTo: string | null;
  activeDays: number;
  liftId: number;
  /** 「預約當時的廠區＋車子現在的出廠序號」 */
  liftLabel: string;
  /** 預約記下的車號（當時的） */
  liftCode: string;
  liftName: string;
  /** 稱呼旁邊的灰字：當時的車號和車名 */
  liftDetail: string;
  siteId: number;
  userId: number;
  userName: string;
  note: string;
  status: ReservationRowStatus;
  statusLabel: string;
  /** 狀態標籤的顏色 */
  statusColor: string;
  /** 來源，和建立、改派或拆出這筆預約的人 */
  origin: ReservationOrigin;
  createdByName: string;
  cancelledByName: string | null;
  /** 建立時間：排序用的原始時間（ISO 8601，UTC），和顯示用的文字（台灣時間 MM/DD HH:mm，不是今年的加上年份） */
  createdAt: string;
  createdAtLabel: string;
  /** 最近一次的 LINE 通知；沒有紀錄時是 null */
  lineNotification: LineNotificationLabel | null;
  /** 改派狀況和經過；沒有改派過時是 null */
  reassignment: ReassignmentLabel | null;
};

/** 改派狀況在畫面上的文字（換車、改派出去各一行，有的才寫），和小視窗裡由新到舊的每一次 */
export type ReassignmentLabel = { lines: string[]; steps: ReassignmentStep[] };

/** 小視窗裡的一次改派；movedOut 是改派出去（那幾天搬到新預約，不算進次數） */
export type ReassignmentStep = {
  id: number;
  atLabel: string;
  actorName: string;
  daysLabel: string;
  fromLabel: string;
  toLabel: string;
  movedOut: boolean;
};

/** 例如「已改派 2 次，原為 北部廠區 19827」、「12/28（一）–12/29（二）已改派到 南部廠區 20311 等 2 次」；時間格式和建立時間相同 */
export function reassignmentLabel({ moved, movedOut }: ReassignmentHistory, today: string): ReassignmentLabel | null {
  if (moved.length === 0 && movedOut.length === 0) return null;
  const lines: string[] = [];
  if (moved.length > 0) lines.push(`已改派 ${moved.length} 次，原為 ${moved[0].fromLabel}`);
  if (movedOut.length > 0) {
    const times = movedOut.length > 1 ? ` 等 ${movedOut.length} 次` : "";
    lines.push(`${formatShortRangeLabel(movedOut[0].days, today)}已改派到 ${movedOut[0].toLabel}${times}`);
  }
  const step = (isOut: boolean) => (r: Reassignment): ReassignmentStep => ({
    id: r.id,
    atLabel: formatTaipeiShortDateTime(r.at, today),
    actorName: r.actorName,
    daysLabel: formatShortRangeLabel(r.days, today),
    fromLabel: r.fromLabel,
    toLabel: r.toLabel,
    movedOut: isOut,
  });
  // 先後以操作紀錄的順序（id）為準
  const steps = [...moved.map(step(false)), ...movedOut.map(step(true))].sort((a, b) => b.id - a.id);
  return { lines, steps };
}

/** 最近一次的 LINE 通知在畫面上的文字；failed 是發送失敗，用紅字顯示 */
export type LineNotificationLabel = { text: string; failed: boolean };

const NOTIFICATION_EVENT_LABEL: Record<ReservationNotification["event"], string> = { cancelled: "取消", reassigned: "改派", reserved: "預約成功" };

/** 時間接在結果後面：全形的「）」後面不加空格 */
const NOTIFICATION_RESULT_LABEL: Record<ReservationNotification["result"], string> = {
  sent: "已發送 ",
  failed: "發送失敗 ",
  skipped_self: "未發送（本人操作）",
};

/** 例如「取消的 LINE 通知已發送 12/21 14:30」；時間格式和建立時間相同 */
export function lineNotificationLabel(notification: ReservationNotification, today: string): LineNotificationLabel {
  const { event, result, occurredAt } = notification;
  return {
    text: `${NOTIFICATION_EVENT_LABEL[event]}的 LINE 通知${NOTIFICATION_RESULT_LABEL[result]}${formatTaipeiShortDateTime(occurredAt, today)}`,
    failed: result === "failed",
  };
}

/** 管理對話框在操作前的說明：取消、改派都會發送 LINE 通知給預約人，處理自己的預約時也一樣 */
export function notificationNotice(reservation: Pick<ManagedReservation, "userName">): string {
  return `會發送 LINE 通知給${reservation.userName}`;
}

const RESERVE_SKIP_NOTICE: Record<ReserveNotificationSkipReason, string> = {
  past: "日期都已經過去，不會發送 LINE 通知",
  self: "這是你自己的預約，不會發送 LINE 通知",
};

/**
 * 補登表單在送出前的說明：會不會發送 LINE 通知、發給誰，不發送時寫原因；結束日或使用者還沒選時是 null（不顯示）。
 * 這是用頁面算好的 today 做的預告，實際是否發送以送出後回傳的結果為準（#203）
 */
export function reserveNotice(input: {
  endDate: string | undefined;
  user: UserOption | undefined;
  /** 登入者的使用者 id；系統管理員是 null */
  viewerUserId: number | null;
  today: string;
}): string | null {
  const { endDate, user, viewerUserId, today } = input;
  if (endDate === undefined || user === undefined) return null;
  const decision = reserveNotificationDecision({ endDate, userId: user.id, operatorUserId: viewerUserId, today });
  return decision.send ? notificationNotice({ userName: user.name }) : RESERVE_SKIP_NOTICE[decision.reason];
}

/** 補登、取消或改派之後這次 LINE 通知的結果：results 是送出的通知；沒有送出任何通知時是 null（不顯示） */
export function notificationOutcome(results: readonly { result: "sent" | "failed" }[]): "sent" | "failed" | null {
  return results[0]?.result ?? null;
}

/** 完成畫面上這次 LINE 通知的結果；type 是提示框的樣式 */
export type NotificationResultView = { type: "success" | "error"; text: string };

/** viewerUserId 是登入者的使用者 id（系統管理員是 null）：發給自己的通知失敗時，不請他另外聯絡自己 */
export function notificationResultView(
  result: "sent" | "failed",
  holder: Pick<ManagedReservation, "userId" | "userName">,
  viewerUserId: number | null,
): NotificationResultView {
  if (result === "sent") return { type: "success", text: `已發送 LINE 通知給${holder.userName}` };
  return { type: "error", text: holder.userId === viewerUserId ? "LINE 通知發送失敗" : `LINE 通知發送失敗，請另外聯絡${holder.userName}` };
}

/** 補登後完成畫面的內容；segments 讀不到時是 null，沒有發送通知時沒有 notification */
export type ReserveDoneView = { segments: ReservationRow[] | null; notification?: NotificationResultView };

/**
 * 補登成立後要顯示的完成畫面，null 是直接關掉對話框。有發送 LINE 通知時一律顯示結果；
 * 沒有發送時，只有補好的那段不在列表範圍內（filter，車況表是 null）才列出那段
 */
export function reserveDoneView(
  result: { notification: "sent" | "failed" | null; segments: ReservationRow[] | null },
  { user, viewerUserId, filter }: { user: UserOption; viewerUserId: number | null; filter: ReservationFilterValues | null },
): ReserveDoneView | null {
  const { notification, segments } = result;
  if (notification) return { segments, notification: notificationResultView(notification, { userId: user.id, userName: user.name }, viewerUserId) };
  return filter && segments && revealFilter(filter, segments) ? { segments } : null;
}

/** 平台上稱呼旁邊的灰字：車號（沒有時是「進場檢查中」）和車名，例如「3　三號車」 */
export function liftCodeAndName(code: string | null, name: string): string {
  return `${liftCodeLabel(code)}　${name}`;
}

/** today 是台灣時間的今天（YYYY-MM-DD），判斷建立時間和 LINE 通知的時間要不要加年份 */
export function reservationRow(item: ReservationListItem, today: string): ReservationRow {
  const r = item.reservation;
  const status: ReservationRowStatus = r.status === "cancelled" ? "cancelled" : r.endedEarly ? "ended_early" : "active";
  return {
    id: r.id,
    date: r.startDate,
    endDate: r.endDate,
    activeFrom: r.activeRange?.from ?? null,
    activeTo: r.activeRange?.to ?? null,
    activeDays: r.activeDays,
    liftId: item.lift.id,
    // 廠區和車號是預約記下的，之後這台車換廠區、換車號都不影響；出廠序號用車子現在的，修正過序號的車在舊預約上也顯示新的（#266）
    liftLabel: liftSerialLabel(item.site.name, item.lift.serialNumber),
    liftCode: r.liftCode,
    liftName: item.lift.name,
    liftDetail: liftCodeAndName(r.liftCode, item.lift.name),
    siteId: item.site.id,
    userId: r.userId,
    userName: item.userName,
    note: r.note,
    status,
    statusLabel: RESERVATION_ROW_STATUS[status].label,
    statusColor: RESERVATION_ROW_STATUS[status].color,
    origin: item.origin,
    createdByName: item.createdByName,
    cancelledByName: item.cancelledByName,
    createdAt: r.createdAt.toISOString(),
    createdAtLabel: formatTaipeiShortDateTime(r.createdAt, today),
    lineNotification: item.lastNotification && lineNotificationLabel(item.lastNotification, today),
    reassignment: reassignmentLabel(item.reassignments, today),
  };
}

const ORIGIN_LABEL: Record<ReservationOrigin, string> = { created: "建立", reassigned: "改派", split: "拆出" };

/** 狀態下方的小字，桌機列表和手機卡片共用：由誰建立、改派或拆出，已取消時是由誰取消 */
export function statusByline(row: ReservationRow): string | null {
  if (row.status === "cancelled") return row.cancelledByName ? `由 ${row.cancelledByName} 取消` : null;
  return `由 ${row.createdByName} ${ORIGIN_LABEL[row.origin]}`;
}

/** 「日期範圍」欄的排序：依開始日由早到晚，開始日相同時依預約編號 */
export function compareByDateRange(a: ReservationRow, b: ReservationRow): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id;
}

/** 「建立時間」欄的排序：依建立時間由早到晚，建立時間相同時依預約編號 */
export function compareByCreatedAt(a: ReservationRow, b: ReservationRow): number {
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id - b.id;
}

/** 手機卡片的順序：依建立時間由新到舊，跟表格預設的排序一樣（#141）；不改動傳進來的陣列 */
export function cardOrder(rows: readonly ReservationRow[]): ReservationRow[] {
  return [...rows].sort((a, b) => compareByCreatedAt(b, a));
}

/** 有日子被取消或提早結束釋出時，另外寫出還有效的日子；有效的日子就是整段，或每一天都取消時是 null */
export function activeRangeNote(row: ReservationRow, today: string): string | null {
  if (!row.activeFrom || !row.activeTo) return null;
  if (row.activeFrom === row.date && row.activeTo === row.endDate) return null;
  return `有效：${formatShortRangeLabel({ from: row.activeFrom, to: row.activeTo }, today)}`;
}

/** 「取消／改派」要處理的預約；已取消（沒有有效的日子）時沒有這個操作，是 null */
export function manageTarget(row: ReservationRow): ManagedReservation | null {
  if (row.status === "cancelled" || !row.activeFrom || !row.activeTo) return null;
  return {
    id: row.id,
    date: row.date,
    endDate: row.endDate,
    activeFrom: row.activeFrom,
    activeTo: row.activeTo,
    liftId: row.liftId,
    liftLabel: row.liftLabel,
    liftDetail: row.liftDetail,
    userId: row.userId,
    userName: row.userName,
    note: row.note,
    lineNotification: row.lineNotification,
    reassignment: row.reassignment,
  };
}

/** 管理者取消或改派之後拆出來的各段：items 裡屬於 ids、而且還有有效日子的預約，依有效的第一天排序 */
export function segmentsOf(items: readonly ReservationListItem[], ids: readonly number[], today: string): ReservationRow[] {
  const wanted = new Set(ids);
  return items
    .filter((i) => wanted.has(i.reservation.id) && i.reservation.activeRange !== null)
    .map((i) => reservationRow(i, today))
    .sort((a, b) => (a.activeFrom! < b.activeFrom! ? -1 : a.activeFrom! > b.activeFrom! ? 1 : a.id - b.id));
}

/** 預約列表的篩選條件；null 是不篩選。日期是台灣時間的 YYYY-MM-DD */
export type ReservationFilterValues = {
  from: string | null;
  to: string | null;
  site: number | null;
  lift: number | null;
  user: number | null;
};

/** 預約管理頁的網址參數 */
export type ReservationSearchParams = Partial<Record<"from" | "to" | "site" | "lift" | "user", string>>;

/** 把網址參數轉成篩選條件：沒有日期、日期是空字串或格式不對時不限；不認得的廠區、自走車、使用者當作全部 */
export function reservationFilterFromParams(
  params: ReservationSearchParams,
  known: Record<"sites" | "lifts" | "users", readonly { id: number }[]>,
): ReservationFilterValues {
  const date = (raw: string | undefined) => (raw !== undefined && isDateString(raw) ? raw : null);
  const id = (list: readonly { id: number }[], raw: string | undefined) => list.find((x) => String(x.id) === raw)?.id ?? null;
  return {
    from: date(params.from),
    to: date(params.to),
    site: id(known.sites, params.site),
    lift: id(known.lifts, params.lift),
    user: id(known.users, params.user),
  };
}

/** 沒有設任何篩選條件：預約管理頁的預設，也是「清除篩選」之後的條件 */
export const EMPTY_RESERVATION_FILTER: ReservationFilterValues = { from: null, to: null, site: null, lift: null, user: null };

/** 有沒有設篩選條件：任何一個條件不是不限就算有 */
export function isReservationFiltered(filter: ReservationFilterValues): boolean {
  return Object.values(filter).some((v) => v !== null);
}

/** 把篩選條件轉成網址的查詢字串（不含問號），只寫入有設定的條件；全部不限時是空字串 */
export function reservationFilterQuery(filter: ReservationFilterValues): string {
  const params = new URLSearchParams();
  for (const key of ["from", "to", "site", "lift", "user"] as const) {
    const value = filter[key];
    if (value !== null) params.set(key, String(value));
  }
  return params.toString();
}

/**
 * 一段預約在列表上看不看得到，和列表查詢一致：整段的日期範圍（含已取消的日子）和篩選的日期範圍有重疊，
 * 而且預約記下的廠區、自走車、使用者都符合；不限的條件算符合
 */
function visibleIn(filter: ReservationFilterValues, row: ReservationRow): boolean {
  return (
    (filter.from === null || row.endDate >= filter.from) &&
    (filter.to === null || row.date <= filter.to) &&
    (filter.site === null || row.siteId === filter.site) &&
    (filter.lift === null || row.liftId === filter.lift) &&
    (filter.user === null || row.userId === filter.user)
  );
}

/**
 * 處理完（取消、改派、補登）的各段有看不到的時，看得到全部要用的篩選條件和看不到的段數；每一段都看得到時是 null。
 * 沒有有效日子的段不算。
 */
export function revealFilter(
  filter: ReservationFilterValues,
  segments: readonly ReservationRow[],
): { hidden: number; filter: ReservationFilterValues } | null {
  const active = segments.filter((s) => s.activeFrom !== null && s.activeTo !== null);
  const hidden = active.filter((s) => !visibleIn(filter, s)).length;
  if (hidden === 0) return null;
  // 日期範圍：目前的範圍和各段有效的日子取聯集；不限的那一端維持不限
  const froms = active.map((s) => s.activeFrom!);
  const tos = active.map((s) => s.activeTo!);
  const from = filter.from === null ? null : froms.reduce((a, b) => (b < a ? b : a), filter.from);
  const to = filter.to === null ? null : tos.reduce((a, b) => (b > a ? b : a), filter.to);
  // 車、廠區、使用者：有任何一段不符合就清成不限，符合時保留。
  // 取消、改派前後是同一位使用者，所以使用者篩選會保留；補登可以替別的使用者預約，不同時才清掉
  const site = active.every((s) => s.siteId === filter.site) ? filter.site : null;
  const lift = active.every((s) => s.liftId === filter.lift) ? filter.lift : null;
  const user = active.every((s) => s.userId === filter.user) ? filter.user : null;
  return { hidden, filter: { ...filter, from, to, site, lift, user } };
}

/** 「取消／改派」打開時預設處理的日子：從車況表點某一格進來時只有那一天（clicked），沒有點特定日期時是整段有效的日子（#151） */
export function defaultManageDays(reservation: Pick<ManagedReservation, "activeFrom" | "activeTo">, clicked?: string): DateRange {
  return clicked === undefined ? { from: reservation.activeFrom, to: reservation.activeTo } : { from: clicked, to: clicked };
}

/** 選的日子裡已經過去的那幾天（早於台灣時間的今天，今天不算過去）；沒有時是 null（#151） */
export function pastDays(days: DateRange, today: string): DateRange | null {
  if (days.from >= today) return null;
  return { from: days.from, to: days.to < today ? days.to : addDaysToDate(today, -1) };
}

/** 補登表單上要標示錯誤的欄位；null 表示不對應任何欄位，用提示訊息顯示 */
export type ReserveErrorField = "dates" | "userId" | "liftId" | null;

/**
 * 補登的日期選擇器裡這一天能不能點（#140）：一段最多 RESERVATION_MAX_DAYS 天。
 * other 是已經選好的另一端：選好開始日後，結束日只能選到開始日 + 13 天；先選了結束日時，開始日只能選到結束日前 13 天。
 * 比 other 早（或晚）的日子選了會自動對調成開始日和結束日，一樣只到前後 13 天。
 * 不看正在選哪一端：選擇器送出時會再用開始日驗一次結束日，這時焦點可能已經在別的欄位。
 * 另一端還沒有日子時都能點（開始日不限制，包括過去）。伺服器端照樣會檢查天數。
 */
export function isReserveDateDisabled(date: string, other: string | null): boolean {
  if (other === null) return false;
  const window = endDateWindow(other);
  return date > window.to || date < addDaysToDate(other, -(RESERVATION_MAX_DAYS - 1));
}

/**
 * 補登的日期選擇器問某一天能不能點時，要拿哪一天當另一端（交給 isReserveDateDisabled）；null 表示不限制。
 * - from：選擇器給的另一端，也就是這次已經選過的那一端，有就用它。
 * - 沒有 from 而且正在選結束日：用選擇器目前的開始日（pickedStart）；還沒動過選擇器時就是表單的開始日（formStart）。
 *   選擇器送出時會再驗一次開始日，這時沒有 from、焦點還在結束日，表單也還沒更新，
 *   所以不能拿表單的開始日來比，否則離它超過 13 天的新日期整段都不會採用（#192）。
 * - 其他情況（正在選開始日）不限制。
 */
export function reserveOtherEnd({
  from,
  picking,
  pickedStart,
  formStart,
}: {
  from: string | null;
  picking: "start" | "end";
  pickedStart: string | null;
  formStart: string | null;
}): string | null {
  if (from !== null) return from;
  return picking === "end" ? (pickedStart ?? formStart) : null;
}

/**
 * 補登失敗時畫面怎麼顯示：原因放在哪個欄位，有卡住的日期時另外列出（連續的日子合成一段）。
 * 日期不對、超過 14 天、有一天卡住（車被別人預約、使用者那天已經預約了這台）都放在日期欄位。
 */
export function reserveErrorView(error: RuleError): { field: ReserveErrorField; message: string; blockedDates: string | null } {
  const field: ReserveErrorField =
    error.code === "lift_taken" || error.code === "date_out_of_range" || error.code === "invalid_input"
      ? "dates"
      : error.code === "user_not_active" || error.code === "user_not_found"
        ? "userId"
        : error.code === "lift_unavailable" || error.code === "lift_not_found"
          ? "liftId"
          : null;
  const blockedDates = error.blockedDates && error.blockedDates.length > 0 ? formatDatesLabel(error.blockedDates) : null;
  return { field, message: error.message, blockedDates };
}

/** 因為自走車維修中、除役、換廠區或使用者停用而被取消的一筆預約：被取消的日子從 date 到 endDate；liftLabel 是預約當時的廠區＋車子現在的出廠序號 */
export type CancelledReservationItem = { id: number; date: string; endDate: string; userId: number; userName: string; liftLabel: string };

/**
 * 連帶取消的預約，給畫面列出受影響的預約：每筆寫出預約人、預約當時的廠區＋車子現在的出廠序號、被取消的是哪幾天（今天起的日子，不是整段的範圍）。
 * lookups.lifts 是車子現在的資料，找不到時用預約記下的出廠序號；lookups.userName 是預約上沒有名字時用的名字（停用使用者時就是被停用的人）。
 */
export function cancelledDaysItems(
  cancelled: readonly {
    reservation: Pick<Reservation, "id" | "siteId" | "liftId" | "liftSerialNumber" | "userId"> & { userName?: string };
    days: DateRange;
  }[],
  lookups: { sites: readonly Pick<Site, "id" | "name">[]; lifts: readonly Pick<Lift, "id" | "serialNumber">[]; userName?: string },
): CancelledReservationItem[] {
  const siteNames = new Map(lookups.sites.map((s) => [s.id, s.name]));
  const serials = new Map(lookups.lifts.map((l) => [l.id, l.serialNumber]));
  return cancelled.map(({ reservation: r, days }) => ({
    id: r.id,
    date: days.from,
    endDate: days.to,
    userId: r.userId,
    userName: r.userName ?? lookups.userName ?? "",
    liftLabel: liftSerialLabel(siteNames.get(r.siteId) ?? "", serials.get(r.liftId) ?? r.liftSerialNumber),
  }));
}

/** 因自走車異動而取消的一筆預約，加上這次 LINE 通知的結果；沒有對應的通知時是 null（不顯示） */
export type NotifiedReservationItem = CancelledReservationItem & { notification: "sent" | "failed" | null };

/** 把每一則 LINE 通知的結果標在它涵蓋的每一筆預約：一位預約人的好幾筆預約合成一則通知，結果相同 */
export function withNotificationResults(
  items: readonly CancelledReservationItem[],
  results: readonly { result: "sent" | "failed"; reservationIds: readonly number[] }[],
): NotifiedReservationItem[] {
  const byReservation = new Map(results.flatMap((r) => r.reservationIds.map((id) => [id, r.result] as const)));
  return items.map((item) => ({ ...item, notification: byReservation.get(item.id) ?? null }));
}

/** 完成畫面上方的提示：發送失敗、要另外聯絡的人，同一個人只列一次，不同人同名時寫出人數；沒有人失敗時是 null */
export function failedNotificationText(items: readonly NotifiedReservationItem[]): string | null {
  const idsByName = new Map<string, Set<number>>();
  for (const { notification, userName, userId } of items) {
    if (notification === "failed") idsByName.set(userName, (idsByName.get(userName) ?? new Set()).add(userId));
  }
  if (idsByName.size === 0) return null;
  const people = [...idsByName].map(([name, ids]) => (ids.size > 1 ? `${name}（${ids.size} 位）` : name));
  return `LINE 通知發送失敗：${people.join("、")}，請另外聯絡`;
}
