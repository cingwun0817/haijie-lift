import { addDaysToDate, formatMonthDay, formatRangeLabel, taipeiDate } from "@/lib/taipei-time";
import { datesOf, overlapOf } from "@/reservation/reservation-days";
import { findLiftByLabel, readReservationText, type ReservationText } from "@/reservation/reservation-text";
import {
  CANCEL_DEADLINE_MESSAGE,
  canReportUncharged,
  cannotEndEarly,
  checkUserReservableDate,
  checkUserReservableRange,
  endDateWindow,
  missingProfileField,
  userStartWindow,
  userCanCancel,
  userCanEndEarly,
  type ReservationRules,
  type UnchargedCandidate,
} from "@/reservation/rules";
import { isTrade, liftSerialLabel, TRADE_LABEL, TRADES, type DateRange, type Lift, type LiftDay, type MyReservation, type Notification, type NotificationKind, type NotificationRecordTarget, type Reservation, type RuleError, type RegistrationDraft, type Site, type Trade, type User } from "@/reservation/types";
import type { LineClient, LineMessage, PostbackAction } from "./client";
import type { MessageEvent, PostbackEvent, WebhookBody, WebhookEvent } from "./events";
import { listLiftLabel } from "./flex";
import { createMemoryRepairDrafts, type RepairDrafts } from "./repair-drafts";
import { createMemoryReservationNoteDrafts, type ReservationBooking, type ReservationNoteDrafts } from "./reservation-note-drafts";
import { MY_RESERVATIONS_PAGE_SIZE, replies, type ManageOp } from "./replies";
import { verifySignature } from "./signature";

export type LineAdapterDeps = {
  rules: ReservationRules;
  client: LineClient;
  channelSecret: string;
  /** 現在時間；預約規則模組不讀系統時鐘，由這裡傳入 */
  now: () => Date;
  /** 報修進行到一半的狀態；省略時用這個轉接層自己的記憶體 */
  repairDrafts?: RepairDrafts;
  /** 按下「預約」後、等待備註的狀態；省略時用這個轉接層自己的記憶體 */
  noteDrafts?: ReservationNoteDrafts;
  /** 平台首頁的網址，附在啟用推播裡；沒有設定時推播不附連結 */
  platformUrl?: string | null;
};

/** 圖文選單的 postback data（action=reserve、action=my-reservations、action=repair） */
export const MENU_ACTIONS = { reserve: "reserve", myReservations: "my-reservations", repair: "repair" } as const;

export type MenuAction = (typeof MENU_ACTIONS)[keyof typeof MENU_ACTIONS];

export function menuPostbackData(action: MenuAction): string {
  return new URLSearchParams({ action }).toString();
}

/** 選廠區的按鈕、車況卡片上「預約」按鈕、我的預約卡片上「取消」按鈕、選工種按鈕的 postback data */
const SITE_ACTION = "site";
/** 選好開始日後，選結束日的日期選擇器：data 帶開始日（start），選好的結束日在 postback.params.date */
const RESERVE_END_ACTION = "reserve-end";
const BOOK_ACTION = "book";
/** 問「要加備註嗎？」時，「不用備註」按鈕：直接建立預約 */
const BOOK_WITHOUT_NOTE_ACTION = "book-no-note";
/** 預約流程各步驟（選日期、選廠區、問備註）的「算了」：放棄這次預約，還沒有建立任何預約 */
const RESERVE_GIVE_UP_ACTION = "reserve-give-up";
/**
 * 我的預約卡片上的「取消」和預約收據上的「取消預約」：先問「確定取消？」；按「確認」才取消，按「算了」保留。
 * data 帶預約 id、當時的車（lift）和日期（date）：改派會保留同一筆預約 id 但換車，
 * 舊卡片上的按鈕靠 lift 認出已改派；找不到預約時靠 date 說明是過期還是已取消。
 */
const CANCEL_ACTION = "cancel";
const CANCEL_CONFIRM_ACTION = "cancel-confirm";
const CANCEL_KEEP_ACTION = "cancel-keep";
/**
 * 已經開始的預約上的「結束」（提早結束）：先問「確定今天結束？」；按「確認」才結束，按「算了」保留。
 * data 帶預約 id、當時的車（lift）和結束日（date），用法同「取消」。
 */
const END_ACTION = "end";
const END_CONFIRM_ACTION = "end-confirm";
const END_KEEP_ACTION = "end-keep";
const TRADE_ACTION = "trade";
/** 報修：選廠區、選車、不報修了 */
const REPAIR_SITE_ACTION = "repair-site";
const REPAIR_LIFT_ACTION = "repair-lift";
const REPAIR_CANCEL_ACTION = "repair-cancel";
/**
 * 「報修」底下的兩個選項（只給可以做未充電回報的人）：故障報修、未充電回報。
 * 未充電回報：選廠區、選車、確認卡上的確認（data 帶車、使用日和使用者，按確認時規則模組再算一次）、不回報了
 */
const REPAIR_FAULT_ACTION = "repair-fault";
const UNCHARGED_ACTION = "uncharged";
const UNCHARGED_SITE_ACTION = "uncharged-site";
const UNCHARGED_LIFT_ACTION = "uncharged-lift";
const UNCHARGED_CONFIRM_ACTION = "uncharged-confirm";
const UNCHARGED_CANCEL_ACTION = "uncharged-cancel";

function tradeActions(): PostbackAction[] {
  return TRADES.map((trade) => ({
    type: "postback",
    label: TRADE_LABEL[trade],
    data: new URLSearchParams({ action: TRADE_ACTION, trade }).toString(),
    displayText: TRADE_LABEL[trade],
  }));
}

/** 使用者直接打字回覆工種（例如「方管」）時，對應到的工種 */
function tradeFromText(text: string): Trade | null {
  const t = text.trim();
  return TRADES.find((trade) => TRADE_LABEL[trade] === t) ?? null;
}

/** 純文字訊息的內容；貼圖、圖片等其他訊息是 null */
function textOf(event: MessageEvent): string | null {
  return event.message.type === "text" && "text" in event.message ? event.message.text : null;
}

type CancelTarget = { id: number; liftId: number; endDate: string; startDate: string };

/** 「取消」（我的預約）或「取消預約」（收據）按鈕；label 是「廠區＋出廠序號」 */
export function cancelAction(r: CancelTarget, label: string, buttonLabel = "取消"): PostbackAction {
  return {
    type: "postback",
    label: buttonLabel,
    // date 是結束日：找不到這筆預約時，用來判斷整段是不是已經過了
    data: new URLSearchParams({ action: CANCEL_ACTION, reservation: String(r.id), lift: String(r.liftId), date: r.endDate }).toString(),
    displayText: `${buttonLabel} ${label} · ${formatRangeLabel({ from: r.startDate, to: r.endDate })}`,
  };
}

/** 「結束」（提早結束）按鈕；label 是「廠區＋出廠序號」 */
export function endAction(r: CancelTarget, label: string): PostbackAction {
  return {
    type: "postback",
    label: "結束",
    data: new URLSearchParams({ action: END_ACTION, reservation: String(r.id), lift: String(r.liftId), date: r.endDate }).toString(),
    displayText: `結束 ${label} · ${formatRangeLabel({ from: r.startDate, to: r.endDate })}`,
  };
}

function cancelConfirmAction(r: CancelTarget): PostbackAction {
  return {
    type: "postback",
    label: "確認",
    data: new URLSearchParams({ action: CANCEL_CONFIRM_ACTION, reservation: String(r.id), lift: String(r.liftId) }).toString(),
    displayText: "確認取消",
  };
}

function endConfirmAction(r: CancelTarget): PostbackAction {
  return {
    type: "postback",
    label: "確認",
    data: new URLSearchParams({ action: END_CONFIRM_ACTION, reservation: String(r.id), lift: String(r.liftId) }).toString(),
    displayText: "確認今天結束",
  };
}

const END_KEEP: PostbackAction = {
  type: "postback",
  label: "算了",
  data: new URLSearchParams({ action: END_KEEP_ACTION }).toString(),
  displayText: "算了",
};

const RESERVE_GIVE_UP: PostbackAction = {
  type: "postback",
  label: "算了",
  data: new URLSearchParams({ action: RESERVE_GIVE_UP_ACTION }).toString(),
  displayText: "算了",
};

const CANCEL_KEEP: PostbackAction = {
  type: "postback",
  label: "算了",
  data: new URLSearchParams({ action: CANCEL_KEEP_ACTION }).toString(),
  displayText: "算了",
};

/** 預約收據和補登通知上的「我的預約」按鈕：和圖文選單的「我的預約」相同 */
const MY_RESERVATIONS: PostbackAction = {
  type: "postback",
  label: "我的預約",
  data: menuPostbackData(MENU_ACTIONS.myReservations),
  displayText: "我的預約",
};

/** 選好日期後，選廠區的按鈕；按鈕文字由 replies 決定 */
function siteAction(site: Site, range: DateRange, label: string): PostbackAction {
  return {
    type: "postback",
    label,
    data: new URLSearchParams({ action: SITE_ACTION, site: String(site.id), start: range.from, end: range.to }).toString(),
    displayText: `${site.name} · ${formatRangeLabel(range)}`,
  };
}

/** 預約文字指定的車不能預約時的「看其他空車」：沿用同一段日期和那台車的廠區，直接到選車（同選廠區的按鈕） */
function otherLiftsAction(site: Site, range: DateRange): PostbackAction {
  return { ...siteAction(site, range, "看其他空車"), displayText: `看其他空車 · ${formatRangeLabel(range)}` };
}

/**
 * 收據上的「同一段日期再預約一台」：沿用這筆預約的日期範圍和廠區，直接到選車（同選廠區的按鈕）。
 * again 讓沒有空車時的回覆改成提示改選別的廠區。
 */
export function bookAnotherAction(r: Pick<Reservation, "siteId" | "startDate" | "endDate">): PostbackAction {
  const range = { from: r.startDate, to: r.endDate };
  return {
    type: "postback",
    label: "同一段日期再預約一台",
    data: new URLSearchParams({ action: SITE_ACTION, site: String(r.siteId), start: range.from, end: range.to, again: "1" }).toString(),
    displayText: `再預約一台 · ${formatRangeLabel(range)}`,
  };
}

/** 我的預約的「下一頁」 */
function myReservationsPageAction(page: number): PostbackAction {
  return {
    type: "postback",
    label: "下一頁",
    data: new URLSearchParams({ action: MENU_ACTIONS.myReservations, page: String(page) }).toString(),
    displayText: "我的預約：下一頁",
  };
}

/** 選結束日的日期選擇器的 data */
function endPickerData(start: string): string {
  return new URLSearchParams({ action: RESERVE_END_ACTION, start }).toString();
}

/** postback data 裡的正整數 id；不正確時回傳 null */
function idParam(params: URLSearchParams, name: string): number | null {
  const id = Number(params.get(name));
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** 車況卡片上的「預約」；按鈕文字要在 LIST_BUTTON_LABEL_MAX 字內，label 用列表的短稱呼（listLiftLabel），30 列的 displayText 才不會撐大泡泡 */
export function bookAction(liftId: number, label: string, range: DateRange): PostbackAction {
  return {
    type: "postback",
    label: "預約",
    data: new URLSearchParams({ action: BOOK_ACTION, lift: String(liftId), start: range.from, end: range.to }).toString(),
    // 不帶星期：一個廠區 30 台時，每列省下的字數讓整張泡泡留在 LINE 的大小上限內
    displayText: `預約 ${label} · ${formatMonthDayRange(range)}`,
  };
}

/** 一段日期的月日，例如「12/14–12/16」；只有一天時是「12/14」 */
function formatMonthDayRange(range: DateRange): string {
  return range.from === range.to ? formatMonthDay(range.from) : `${formatMonthDay(range.from)}–${formatMonthDay(range.to)}`;
}

function bookWithoutNoteAction({ liftId, startDate, endDate }: ReservationBooking): PostbackAction {
  return {
    type: "postback",
    label: "不用備註，直接預約",
    data: new URLSearchParams({ action: BOOK_WITHOUT_NOTE_ACTION, lift: String(liftId), start: startDate, end: endDate }).toString(),
    displayText: "不用備註",
  };
}

function repairSiteAction(site: Site, label: string): PostbackAction {
  return {
    type: "postback",
    label,
    data: new URLSearchParams({ action: REPAIR_SITE_ACTION, site: String(site.id) }).toString(),
    displayText: `報修：${site.name}`,
  };
}

/** 報修選車列表上的「報修」；按鈕文字要在 LIST_BUTTON_LABEL_MAX 字內，label 同樣用列表的短稱呼 */
export function repairLiftAction(liftId: number, label: string): PostbackAction {
  return {
    type: "postback",
    label: "報修",
    data: new URLSearchParams({ action: REPAIR_LIFT_ACTION, lift: String(liftId) }).toString(),
    displayText: `報修 ${label}`,
  };
}

const REPAIR_CANCEL: PostbackAction = {
  type: "postback",
  label: "不報修了",
  data: new URLSearchParams({ action: REPAIR_CANCEL_ACTION }).toString(),
  displayText: "不報修了",
};

const REPAIR_FAULT: PostbackAction = {
  type: "postback",
  label: "故障報修",
  data: new URLSearchParams({ action: REPAIR_FAULT_ACTION }).toString(),
  displayText: "故障報修",
};

const UNCHARGED: PostbackAction = {
  type: "postback",
  label: "未充電回報",
  data: new URLSearchParams({ action: UNCHARGED_ACTION }).toString(),
  displayText: "未充電回報",
};

function unchargedSiteAction(site: Site, label: string): PostbackAction {
  return {
    type: "postback",
    label,
    data: new URLSearchParams({ action: UNCHARGED_SITE_ACTION, site: String(site.id) }).toString(),
    displayText: `未充電回報：${site.name}`,
  };
}

/** 未充電回報選車列表上的「未充電」；label 同樣用列表的短稱呼 */
export function unchargedLiftAction(liftId: number, label: string): PostbackAction {
  return {
    type: "postback",
    label: "未充電",
    data: new URLSearchParams({ action: UNCHARGED_LIFT_ACTION, lift: String(liftId) }).toString(),
    displayText: `未充電 ${label}`,
  };
}

/** 成立未充電回報的按鈕：確認卡上的「確認」，或選擇記給誰時的人名。data 的格式要能接受以前發出的卡片 */
function unchargedConfirmAction(liftId: number, { usageDate, user }: UnchargedCandidate, label = "確認", displayText = label): PostbackAction {
  return {
    type: "postback",
    label,
    data: new URLSearchParams({ action: UNCHARGED_CONFIRM_ACTION, lift: String(liftId), date: usageDate, user: String(user.id) }).toString(),
    displayText,
  };
}

const UNCHARGED_CANCEL: PostbackAction = {
  type: "postback",
  label: "不回報了",
  data: new URLSearchParams({ action: UNCHARGED_CANCEL_ACTION }).toString(),
  displayText: "不回報了",
};

/** 依廠區分組；保留車況的順序（依廠區名稱、同廠區內依出廠序號自然排序） */
/** 報修選車只列有車號的車（進場檢查中的車還沒有車號，聊天室裡沒辦法稱呼） */
function repairable(days: LiftDay[]): LiftDay[] {
  return days.filter((d) => d.lift.code !== null);
}

function groupBySite(days: LiftDay[]): { site: Site; days: LiftDay[] }[] {
  const groups = new Map<number, { site: Site; days: LiftDay[] }>();
  for (const day of days) {
    const group = groups.get(day.site.id) ?? { site: day.site, days: [] };
    group.days.push(day);
    groups.set(day.site.id, group);
  }
  return [...groups.values()];
}

/** 一則通知的發送結果；reservationIds 是留下紀錄的預約，不留紀錄的通知是空陣列 */
export type DeliveryResult = { userId: number; kind: NotificationKind; result: "sent" | "failed"; reservationIds: number[] };

/** 送出一批通知的結果：成功和失敗的則數，以及依送出順序的每一則 */
export type DeliveryReport = { delivered: number; failed: number; results: DeliveryResult[] };

function notificationMessages(notification: Notification, platformUrl: string | null, today: string): LineMessage[] {
  switch (notification.kind) {
    case "user.activated":
      return [replies.activated(platformUrl)];
    case "reservation.cancelled_by_lift":
      return [replies.cancelledByLift(notification.lift, notification.cause, notification.dates)];
    case "reservation.cancelled_by_manager":
      return [replies.cancelledByManager(notification.range, notification.lift)];
    case "reservation.reserved_by_manager":
      return [replies.reservedByManager(notification.range, notification.lift, notification.note, MY_RESERVATIONS)];
    case "reservation.reassigned":
      return [replies.reassigned(notification.range, notification.from, notification.to)];
    case "uncharged.recorded":
      return [replies.unchargedRecordedNotice(notification.usageDate, notification.lift, notification.monthCount, today)];
    case "uncharged.revoked":
      return [replies.unchargedRevokedNotice(notification.usageDate, notification.lift, notification.reason, notification.monthCount)];
  }
}

/**
 * LINE 轉接層：驗證 webhook 簽章，把 LINE 事件轉成預約規則模組的指令或查詢，
 * 再把結果轉成回覆訊息；也負責把規則模組產生的通知轉成推播。
 * 使用者自己的操作一律用回覆訊息，只有通知才用推播。
 */
export function createLineAdapter({
  rules,
  client,
  channelSecret,
  now,
  repairDrafts = createMemoryRepairDrafts(),
  noteDrafts = createMemoryReservationNoteDrafts(),
  platformUrl = null,
}: LineAdapterDeps) {
  /** 首次加入還沒填完時，請他填下一項：沒有草稿問名字，沒有電話問電話，否則問工種 */
  function askRegistrationStep(draft: RegistrationDraft | null): LineMessage[] {
    if (!draft) return [replies.askNameAgain()];
    if (!draft.phone) return [replies.askPhone(draft.name)];
    return [replies.askTrade(tradeActions())];
  }

  /** 已加入但缺電話或工種的使用者：請他補填缺少的那一項 */
  function askMissingProfile(field: "phone" | "trade"): LineMessage[] {
    return field === "phone"
      ? [replies.profileMissingPhone()]
      : [replies.profileMissingTrade(), replies.askTrade(tradeActions())];
  }

  async function onFollow(lineUserId: string, user: User | null): Promise<LineMessage[]> {
    if (!user) {
      // 之前填到一半：接著填下一項
      const draft = await rules.queries.findRegistrationDraft(lineUserId);
      return draft ? [replies.welcomeBackRegistering(), ...askRegistrationStep(draft)] : [replies.askName()];
    }
    // 封鎖後重新加好友：依 LINE user ID 接回原本的資料
    if (user.status === "disabled") return [replies.welcomeBackDisabled(user)];
    const missing = missingProfileField(user);
    if (missing) return [replies.welcomeBack(user), ...askMissingProfile(missing)];
    if (user.status === "active") return [replies.welcomeBackActive(user)];
    return [replies.welcomeBackPending(user)];
  }

  /** 首次加入：依序收集名字 → 電話 → 工種，三項都填完才建立待啟用的使用者 */
  async function register(lineUserId: string, draft: RegistrationDraft, trade: Trade): Promise<LineMessage[]> {
    if (!draft.phone) return askRegistrationStep(draft);
    const result = await rules.commands.registerUser({ now: now() }, { lineUserId, name: draft.name, phone: draft.phone, trade });
    if (result.ok) return [replies.registered(result.value)];
    if (result.error.code === "line_user_taken") {
      // 同時收到兩則訊息時，另一則已經建立了使用者
      const existing = await rules.queries.findUserByLineUserId(lineUserId);
      if (existing) return [replies.stillPending(existing)];
    }
    return [replies.text(result.error.message)];
  }

  async function onRegistrationText(lineUserId: string, text: string | null): Promise<LineMessage[]> {
    const draft = await rules.queries.findRegistrationDraft(lineUserId);
    if (text === null || !text.trim()) return askRegistrationStep(draft);
    if (!draft) {
      // 第一步：這則文字訊息就是名字
      const result = await rules.commands.saveRegistrationName({ now: now() }, { lineUserId, name: text });
      if (result.ok) return [replies.askPhone(result.value.name)];
      if (result.error.code === "line_user_taken") {
        const existing = await rules.queries.findUserByLineUserId(lineUserId);
        if (existing) return [replies.stillPending(existing)];
      }
      return [replies.invalidName(result.error.message)];
    }
    if (!draft.phone) {
      const result = await rules.commands.saveRegistrationPhone({ now: now() }, { lineUserId, phone: text });
      if (result.ok) return [replies.askTrade(tradeActions())];
      if (result.error.code === "line_user_taken") {
        const existing = await rules.queries.findUserByLineUserId(lineUserId);
        if (existing) return [replies.stillPending(existing)];
      }
      return [replies.invalidPhone(result.error.message)];
    }
    // 工種用按鈕選；直接打出工種名稱也可以
    const trade = tradeFromText(text);
    return trade ? register(lineUserId, draft, trade) : [replies.pickTradeWithButtons(), replies.askTrade(tradeActions())];
  }

  /** 缺資料的使用者補填一項；補完後告訴他還缺什麼，或可以繼續使用了 */
  async function fillProfile(user: User, input: { phone: string } | { trade: Trade }): Promise<LineMessage[]> {
    const result = await rules.commands.fillProfile(asUser(user), input);
    if (!result.ok) {
      return "phone" in input ? [replies.invalidPhone(result.error.message)] : [replies.text(result.error.message)];
    }
    const missing = missingProfileField(result.value);
    if (missing) return askMissingProfile(missing);
    return [replies.profileCompleted(result.value)];
  }

  async function onMessage(event: MessageEvent, lineUserId: string, user: User | null): Promise<LineMessage[]> {
    const text = textOf(event);
    if (!user) return onRegistrationText(lineUserId, text);
    if (user.status === "disabled") return [replies.disabled()];
    const missing = missingProfileField(user);
    if (missing === "phone") {
      // 缺電話的使用者傳來的文字，當作他補填的電話
      return text?.trim() ? fillProfile(user, { phone: text }) : askMissingProfile(missing);
    }
    if (missing === "trade") {
      const trade = text ? tradeFromText(text) : null;
      return trade ? fillProfile(user, { trade }) : askMissingProfile(missing);
    }
    if (user.status === "pending") return [replies.stillPending(user)];
    // 預約文字優先當成新的預約，看不懂車或日期時也一樣：放棄做到一半的報修或備註，免得被當成故障描述或前一筆預約的備註
    const booking = text === null ? null : readReservationText(text);
    if (booking?.endsWithDate) {
      repairDrafts.delete(lineUserId);
      noteDrafts.delete(lineUserId);
      return onReservationText(user, lineUserId, booking);
    }
    // 報修選好車之後，這則文字訊息就是故障描述
    if (repairDrafts.get(lineUserId, now())) return onRepairDescription(user, lineUserId, text);
    // 按下「預約」之後，這則文字訊息就是備註
    if (noteDrafts.get(lineUserId, now())) return onReservationNote(user, lineUserId, text);
    // 開頭是「預約自走車」但結尾不是日期
    if (booking) return [replies.reservationTextNotUnderstood()];
    return [replies.useMenu()];
  }

  /** 圖文選單的「報修」：可以做未充電回報的人先選故障報修或未充電回報，其他人直接進故障報修 */
  async function onRepairMenu(user: User): Promise<LineMessage[]> {
    return canReportUncharged(user) ? [replies.chooseRepairKind(REPAIR_FAULT, UNCHARGED)] : onRepair();
  }

  /** 未充電回報：先選廠區（只列出有可以回報的車：有車號、沒有除役的廠區）。不能回報的人回覆原因 */
  async function onUncharged(user: User): Promise<LineMessage[]> {
    if (!canReportUncharged(user)) return [replies.unchargedFailed("只有工種是工務的人或管理者可以做未充電回報")];
    const groups = groupBySite(repairable(await rules.queries.dayStatus(taipeiDate(now()))));
    if (groups.length === 0) return [replies.noLiftsToReportUncharged()];
    return [replies.unchargedPickSite(groups.map(({ site, days }) => ({ site, lifts: days.length })), unchargedSiteAction)];
  }

  /** 選好廠區：列出這個廠區可以回報的車（維修中的也列），各附「未充電」按鈕；今天回報過、或可以記給的人都已經有人回報的標成「已回報」 */
  async function onUnchargedSite(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    if (!canReportUncharged(user)) return [replies.unchargedFailed("只有工種是工務的人或管理者可以做未充電回報")];
    const siteId = idParam(params, "site");
    const [days, reported] = await Promise.all([
      siteId === null ? Promise.resolve([]) : rules.queries.dayStatus(taipeiDate(now()), { siteId }).then(repairable),
      rules.queries.reportedUnchargedLiftIds(now()),
    ]);
    if (days.length === 0) return [replies.noLiftsToReportUnchargedAtSite()];
    return [
      replies.unchargedPickLift(days, new Set(reported), (day) => unchargedLiftAction(day.lift.id, listLiftLabel(day.site.name, day.lift.serialNumber))),
    ];
  }

  /** 選好車：確認卡列出車、使用日和會被記違規的使用者，今天和前一個使用日是不同人時由回報的人選；不能回報（沒有使用紀錄、已有人回報等）時回覆原因 */
  async function onUnchargedLift(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const liftId = idParam(params, "lift");
    if (liftId === null) return [replies.unchargedFailed("找不到這台自走車，或它已經除役")];
    const ctx = asUser(user);
    const preview = await rules.queries.previewUncharged(ctx, liftId);
    if (!preview.ok) return [replies.unchargedFailed(preview.error.message)];
    const { lift, site, candidates } = preview.value;
    if (candidates.length > 1) {
      return [
        replies.chooseUnchargedUser(
          preview.value,
          taipeiDate(ctx.now),
          (candidate, label, displayText) => unchargedConfirmAction(lift.id, candidate, label, displayText),
          UNCHARGED_CANCEL,
        ),
      ];
    }
    const [only] = candidates;
    return [replies.confirmUncharged({ lift, site, ...only }, unchargedConfirmAction(lift.id, only), UNCHARGED_CANCEL)];
  }

  /** 確認卡上按「確認」或人名：成立違規、回覆「已記錄」並推播給當事人；資料變動或已有人回報時回覆原因 */
  async function onUnchargedConfirm(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const liftId = idParam(params, "lift");
    const userId = idParam(params, "user");
    const usageDate = params.get("date") ?? "";
    if (liftId === null || userId === null) return [replies.unchargedFailed("資料已變動，請重新回報")];
    const result = await rules.commands.reportUncharged(asUser(user), { liftId, usageDate, userId });
    if (!result.ok) return [replies.unchargedFailed(result.error.message)];
    await deliverNotifications(result.notifications);
    const [lift, site, violator] = await Promise.all([
      rules.queries.findLift(result.value.violation.liftId),
      rules.queries.findSite(result.value.violation.siteId),
      rules.queries.findUser(result.value.violation.userId),
    ]);
    return [
      replies.unchargedRecorded({
        // 出廠序號用車子現在的
        lift: { serialNumber: lift?.serialNumber ?? "", name: lift?.name ?? "" },
        site: { name: site?.name ?? "" },
        usageDate: result.value.violation.usageDate,
        user: { name: violator?.name ?? "" },
      }),
    ];
  }

  /** 「報修」：先選廠區（只列出有未除役自走車的廠區） */
  async function onRepair(): Promise<LineMessage[]> {
    const groups = groupBySite(repairable(await rules.queries.dayStatus(taipeiDate(now()))));
    if (groups.length === 0) return [replies.noLiftsToRepair()];
    return [replies.repairPickSite(groups.map(({ site, days }) => ({ site, lifts: days.length })), repairSiteAction)];
  }

  /** 選好廠區：列出這個廠區每台未除役的自走車，各附一個「報修」按鈕 */
  async function onRepairSite(params: URLSearchParams): Promise<LineMessage[]> {
    const siteId = idParam(params, "site");
    const [days, openRepairs] = await Promise.all([
      siteId === null ? Promise.resolve([]) : rules.queries.dayStatus(taipeiDate(now()), { siteId }).then(repairable),
      rules.queries.openRepairCounts(),
    ]);
    if (days.length === 0) return [replies.noLiftsToRepairAtSite()];
    return [replies.repairPickLift(days, openRepairs, (day) => repairLiftAction(day.lift.id, listLiftLabel(day.site.name, day.lift.serialNumber)))];
  }

  /** 選好車：記下這台車，請他輸入故障描述 */
  async function onRepairLift(lineUserId: string, params: URLSearchParams): Promise<LineMessage[]> {
    const liftId = idParam(params, "lift");
    const lift = liftId === null ? null : await rules.queries.findLift(liftId);
    if (!lift || lift.status === "retired") return [replies.repairLiftGone()];
    const site = await rules.queries.findSite(lift.siteId);
    repairDrafts.set(lineUserId, lift.id, now());
    return [replies.askRepairDescription(liftSerialLabel(site?.name ?? "", lift.serialNumber), REPAIR_CANCEL)];
  }

  /** 收到故障描述：建立報修並回覆確認；描述不合格時請他重新輸入 */
  async function onRepairDescription(user: User, lineUserId: string, text: string | null): Promise<LineMessage[]> {
    const draft = repairDrafts.get(lineUserId, now());
    if (!draft) return [replies.useMenu()];
    if (text === null || !text.trim()) return [replies.repairDescriptionRequired(REPAIR_CANCEL)];
    const result = await rules.commands.reportRepair(asUser(user), { liftId: draft.liftId, description: text });
    if (!result.ok) {
      if (result.error.code === "invalid_input") return [replies.repairDescriptionInvalid(result.error.message, REPAIR_CANCEL)];
      repairDrafts.delete(lineUserId);
      return [replies.repairFailed(result.error.message)];
    }
    repairDrafts.delete(lineUserId);
    const [lift, site] = await Promise.all([rules.queries.findLift(result.value.liftId), rules.queries.findSite(result.value.siteId)]);
    return lift && site
      ? [replies.repairReported(taipeiDate(result.value.createdAt), lift, site, result.value.description)]
      : [];
  }

  /**
   * 這段日期不能預約時的回覆：開始日不在可以選的範圍（例如隔天才按舊的日期選擇器）時重新給日期選擇器；
   * 結束日不對時重新給選結束日的日期選擇器。可以時回傳 null。
   * 自己在這段日期裡已經有預約不算（一個人同一天可以預約多台，ADR-0003），選車時另外提醒（見 heldInRange）。
   */
  function checkRange(range: DateRange): LineMessage[] | null {
    const badStart = checkDate(range.from);
    if (badStart) return badStart;
    const badRange = checkUserReservableRange(now(), range);
    if (badRange) {
      return [replies.endDateOutOfRange(badRange.message, endDateWindow(range.from), endPickerData(range.from), RESERVE_GIVE_UP)];
    }
    return null;
  }

  /** 自己在這段日期裡已經有的預約，和每一筆落在這段日期裡的日子 */
  async function heldInRange(user: User, range: DateRange): Promise<{ item: MyReservation; dates: string[] }[]> {
    return (await myItems(user.id)).flatMap((item) => {
      const overlap = item.reservation.activeRange && overlapOf(item.reservation.activeRange, range);
      return overlap ? [{ item, dates: datesOf(overlap) }] : [];
    });
  }

  /** 選的日期不能預約時（例如隔天才按舊的日期選擇器）：說明原因，再給一個新的日期選擇器 */
  function checkDate(date: string): LineMessage[] | null {
    const at = now();
    const badDate = checkUserReservableDate(at, date);
    if (!badDate) return null;
    return [replies.dateOutOfRange(badDate.message, userStartWindow(at), menuPostbackData(MENU_ACTIONS.reserve), RESERVE_GIVE_UP)];
  }

  /**
   * 「預約自走車」：圖文選單是固定的，無法每天更新日期選擇器的範圍，
   * 所以先回覆一個範圍在當下算好的日期選擇器；選好日期後（params.date）再請他選廠區。
   */
  async function onReserve(date: string | undefined): Promise<LineMessage[]> {
    if (!date) return [replies.pickDate(userStartWindow(now()), menuPostbackData(MENU_ACTIONS.reserve), RESERVE_GIVE_UP)];
    const bad = checkDate(date);
    if (bad) return bad;
    return [replies.pickEndDate(date, endDateWindow(date), endPickerData(date), RESERVE_GIVE_UP)];
  }

  /**
   * 選好結束日：確認這段日期可以預約，再請他選廠區；每個廠區附上整段都可以預約的台數。
   */
  async function onReserveEnd(params: URLSearchParams, end: string | undefined): Promise<LineMessage[]> {
    const range = { from: params.get("start") ?? "", to: end ?? "" };
    const bad = checkRange(range);
    if (bad) return bad;
    // 只列出有未除役自走車的廠區
    const [groups, available] = await Promise.all([
      rules.queries.dayStatus(range.from).then(groupBySite),
      rules.queries.availableLiftsForRange(range),
    ]);
    if (groups.length === 0) return [replies.noLifts()];
    return [
      replies.pickSite(
        range,
        groups.map(({ site }) => ({ site, free: available.filter((a) => a.site.id === site.id).length })),
        (site, label) => siteAction(site, range, label),
        RESERVE_GIVE_UP,
      ),
    ];
  }

  /** 按鈕 data 上的一段日期：start、end；舊按鈕只有 date（一天） */
  function rangeParam(params: URLSearchParams): DateRange {
    const from = params.get("start") ?? params.get("date") ?? "";
    return { from, to: params.get("end") ?? from };
  }

  /**
   * 選好廠區（或按了收據上的「同一段日期再預約一台」，data 帶 again）：回覆選車卡片，只列這個廠區這段日期整段都可以預約的車。
   * 自己在這段日期裡已經有預約時，照常列出車，上面先提醒已經預約的日期和車。
   */
  async function onPickSite(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const range = rangeParam(params);
    const bad = checkRange(range);
    if (bad) return bad;
    const siteId = idParam(params, "site");
    const [days, lifts, held] = await Promise.all([
      siteId === null ? Promise.resolve([]) : rules.queries.dayStatus(range.from, { siteId }),
      siteId === null ? Promise.resolve([]) : rules.queries.availableLiftsForRange(range, { siteId }),
      heldInRange(user, range),
    ]);
    if (days.length === 0) return [replies.noLiftsAtSite()];
    if (lifts.length === 0) {
      return [params.has("again") ? replies.noLiftsForAnother(days[0].site, range) : replies.noLiftsForRange(days[0].site, range)];
    }
    return [
      ...(held.length > 0 ? [replies.alreadyReservedReminder(held)] : []),
      replies.liftCards(range, lifts, (l) => bookAction(l.lift.id, listLiftLabel(l.site.name, l.lift.serialNumber), range)),
    ];
  }

  /** 以這位使用者為操作者、現在時間的指令情境 */
  function asUser(user: User) {
    return { actor: { type: "user" as const, userId: user.id }, channel: "chat" as const, now: now() };
  }

  /** 按下「預約」：先確認現在還能預約這段日期，再問「要加備註嗎？」；回覆備註或按「不用備註」後才建立預約 */
  async function onBook(user: User, lineUserId: string, params: URLSearchParams): Promise<LineMessage[]> {
    const liftId = idParam(params, "lift");
    const range = rangeParam(params);
    if (liftId === null) return [replies.reserveFailed("找不到這台自走車")];
    const blocked = await rules.queries.checkReserve(asUser(user), { liftId, startDate: range.from, endDate: range.to });
    if (blocked) return [replies.reserveFailed(blocked.message)];
    const lift = await rules.queries.findLift(liftId);
    if (!lift) return [replies.reserveFailed("找不到這台自走車")];
    const site = await rules.queries.findSite(lift.siteId);
    return [askNote(lineUserId, lift, site, range)];
  }

  /** 記下要預約的車和日期，問「要加備註嗎？」；呼叫端要先確認現在能預約 */
  function askNote(lineUserId: string, lift: Lift, site: Site | null, range: DateRange): LineMessage {
    const booking = { liftId: lift.id, startDate: range.from, endDate: range.to };
    noteDrafts.set(lineUserId, booking, now());
    return replies.askReservationNote(range, liftSerialLabel(site?.name ?? "", lift.serialNumber), bookWithoutNoteAction(booking), RESERVE_GIVE_UP);
  }

  /**
   * 收到預約文字（從平台帶進來，使用者可能改過）：找出車並重新檢查能不能預約，可以時直接問「要加備註嗎？」。
   * 自己在這段日期裡已經有預約時，先提醒，不擋。
   */
  async function onReservationText(
    user: User,
    lineUserId: string,
    { label, range }: Extract<ReservationText, { endsWithDate: true }>,
  ): Promise<LineMessage[]> {
    if (!range) return [replies.reservationTextNotUnderstood()];
    const [lifts, sites] = await Promise.all([rules.queries.listLifts(), rules.queries.listSites()]);
    const sitesById = new Map(sites.map((s) => [s.id, s]));
    const found = findLiftByLabel(
      lifts.flatMap((lift) => {
        const site = sitesById.get(lift.siteId);
        return site ? [{ lift, site, siteName: site.name, serialNumber: lift.serialNumber, code: lift.code, status: lift.status }] : [];
      }),
      label,
    );
    if (!found) return [replies.reservationTextNotUnderstood()];
    const { lift, site } = found;
    const blocked = await rules.queries.checkReserve(asUser(user), { liftId: lift.id, startDate: range.from, endDate: range.to });
    if (blocked) {
      // 日期本身不能預約時，換別台車也沒有用
      const others = checkUserReservableRange(now(), range) ? [] : [otherLiftsAction(site, range)];
      return [replies.reservationTextFailed(blocked.message, [...others, RESERVE_GIVE_UP])];
    }
    const held = await heldInRange(user, range);
    return [...(held.length > 0 ? [replies.alreadyReservedReminder(held)] : []), askNote(lineUserId, lift, site, range)];
  }

  /** 按「不用備註」：直接建立沒有備註的預約 */
  async function onBookWithoutNote(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const liftId = idParam(params, "lift");
    if (liftId === null) return [replies.reserveFailed("找不到這台自走車")];
    const range = rangeParam(params);
    return reservedReply(await rules.commands.reserve(asUser(user), { liftId, startDate: range.from, endDate: range.to }));
  }

  /** 收到備註：建立預約並回覆確認；備註不合格時請他重新輸入；回覆「算了」時放棄 */
  async function onReservationNote(user: User, lineUserId: string, text: string | null): Promise<LineMessage[]> {
    const draft = noteDrafts.get(lineUserId, now());
    if (!draft) return [replies.useMenu()];
    const skip = bookWithoutNoteAction(draft);
    if (text === null || !text.trim()) return [replies.reservationNoteRequired(skip, RESERVE_GIVE_UP)];
    // 直接打出按鈕上的「算了」：和按按鈕一樣放棄，不當成備註
    if (text.trim() === RESERVE_GIVE_UP.label) {
      noteDrafts.delete(lineUserId);
      return [replies.reserveGivenUp()];
    }
    const result = await rules.commands.reserve(asUser(user), { liftId: draft.liftId, startDate: draft.startDate, endDate: draft.endDate, note: text });
    if (!result.ok && result.error.code === "invalid_input") return [replies.reservationNoteInvalid(result.error.message, skip, RESERVE_GIVE_UP)];
    noteDrafts.delete(lineUserId);
    return reservedReply(result);
  }

  /** 預約的結果：成功時回覆確認（含備註），失敗時回覆原因 */
  async function reservedReply(result: Awaited<ReturnType<ReservationRules["commands"]["reserve"]>>): Promise<LineMessage[]> {
    if (!result.ok) return [replies.reserveFailed(result.error.message)];
    const r = result.value;
    const current = await liftAndSite(r);
    if (!current) return [];
    const { lift, site } = current;
    return [replies.reserved(r, lift, site, MY_RESERVATIONS, bookAnotherAction(r), manageAction(r, liftSerialLabel(site.name, lift.serialNumber), "取消預約"))];
  }

  /**
   * 收據和我的預約上的按鈕：還在取消期限內（開始日前一天以前）附「取消」；已經開始、今天不是最後一天附「結束」；
   * 都不是時（例如最後一天）不附。
   */
  function manageAction(r: Reservation, label: string, cancelLabel = "取消"): PostbackAction | undefined {
    if (userCanCancel(now(), r)) return cancelAction(r, label, cancelLabel);
    if (userCanEndEarly(now(), r)) return endAction(r, label);
    return undefined;
  }

  /**
   * 我的預約。一次回覆放不下全部時分頁（每頁 MY_RESERVATIONS_PAGE_SIZE 筆），params 的 page 是第幾頁（從 1 起）；
   * 按舊的「下一頁」時預約可能變少了，超過最後一頁就給最後一頁
   */
  async function onMyReservations(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const items = await myItems(user.id);
    if (items.length === 0) return [replies.noReservations()];
    const manage = (item: MyReservation) => manageAction(item.reservation, liftSerialLabel(item.site.name, item.lift.serialNumber));
    if (items.length <= MY_RESERVATIONS_PAGE_SIZE) return replies.myReservations(items, manage);
    const pages = Math.ceil(items.length / MY_RESERVATIONS_PAGE_SIZE);
    const page = Math.min(Math.max(Math.trunc(Number(params.get("page"))) || 1, 1), pages);
    const start = (page - 1) * MY_RESERVATIONS_PAGE_SIZE;
    return replies.myReservations(items.slice(start, start + MY_RESERVATIONS_PAGE_SIZE), manage, {
      total: items.length,
      from: start + 1,
      next: page < pages ? myReservationsPageAction(page + 1) : null,
    });
  }

  /** 這位使用者「我的預約」裡的這一筆；不在裡面（已取消、已結束、不是他的）時是 undefined */
  async function findMine(user: User, reservationId: number | null) {
    const items = reservationId === null ? [] : await myItems(user.id);
    return items.find((i) => i.reservation.id === reservationId);
  }

  /** 預約現在的車和預約當時的廠區；找不到任何一個時是 null */
  /** 預約的車和預約當時的廠區；車號用預約記下的（之後這台車換了車號，舊的預約仍然是原本的車號） */
  async function liftAndSite(r: Pick<Reservation, "liftId" | "siteId" | "liftCode">) {
    const [lift, site] = await Promise.all([rules.queries.findLift(r.liftId), rules.queries.findSite(r.siteId)]);
    return lift && site ? { lift: { ...lift, code: r.liftCode }, site } : null;
  }

  /** 我的預約：車號用預約記下的（見 liftAndSite） */
  async function myItems(userId: number): Promise<MyReservation[]> {
    const items = await rules.queries.myReservations(userId, now());
    return items.map((item) => ({ ...item, lift: { ...item.lift, code: item.reservation.liftCode } }));
  }

  /**
   * 舊收據或舊卡片上的按鈕：那筆預約已取消、已被改派到別台車、已提早結束或已經結束時，回覆原因；還能操作時是 null。
   * 按鈕上記的車（lift）和預約現在的車不同，就是被改派了。
   */
  async function staleButton(user: User, params: URLSearchParams, op: ManageOp): Promise<LineMessage[] | null> {
    const reservationId = idParam(params, "reservation");
    const found = reservationId === null ? null : await rules.queries.userReservation(user.id, reservationId);
    if (!found) return [replies.manageFailed(op, "找不到這筆預約")];
    const { reservation, days } = found;
    // 先看是不是已取消：改派之後才被取消的，說明已取消比說明改派有用
    if (!reservation.activeRange) return [replies.reservationCancelled(reservation, days)];
    const liftId = idParam(params, "lift");
    if (liftId !== null && liftId !== reservation.liftId) {
      const current = await liftAndSite(reservation);
      return [replies.reassignedSince(op, reservation, current?.lift ?? null, current?.site ?? null)];
    }
    const today = taipeiDate(now());
    if (days.some((d) => d.cancelReason === "ended_early")) return [replies.reservationEndedEarly(reservation.activeRange.to, today)];
    if (reservation.activeRange.to < today) return [replies.reservationEnded(reservation)];
    return null;
  }

  /** 指令失敗：在比對和實際操作之間被改派時，說明改派到哪台；其他情況回覆規則模組給的原因 */
  async function failedReply(user: User, params: URLSearchParams, error: RuleError, op: ManageOp): Promise<LineMessage[]> {
    if (error.code === "reservation_reassigned") {
      const stale = await staleButton(user, params, op);
      if (stale) return stale;
    }
    return [replies.manageFailed(op, error.message)];
  }

  /**
   * 按下「取消」（我的預約）或「取消預約」（收據）：先問「確定取消？」。
   * 已取消、已被改派、已提早結束、已經結束或已過取消期限時，直接說明原因，不問確認。
   */
  async function onCancelAsk(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const stale = await staleButton(user, params, "cancel");
    if (stale) return stale;
    const item = await findMine(user, idParam(params, "reservation"));
    if (!item) return [replies.cancelFailed("找不到這筆預約")];
    if (!item.cancellable) return [replies.cancelFailed(CANCEL_DEADLINE_MESSAGE)];
    return [replies.confirmCancel(item, cancelConfirmAction(item.reservation), CANCEL_KEEP)];
  }

  /**
   * 按下「確認」：真的整段取消；問確認之後才被改派的，同樣不取消。
   * 按鈕上的車交給規則模組在鎖住預約後再比對一次，管理者在這段期間改派的也不會被取消。
   */
  async function onCancel(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const reservationId = idParam(params, "reservation");
    if (reservationId === null) return [replies.cancelFailed("找不到這筆預約")];
    const stale = await staleButton(user, params, "cancel");
    if (stale) return stale;
    const liftId = idParam(params, "lift");
    const result = await rules.commands.cancelReservation(asUser(user), reservationId, liftId ?? undefined);
    if (!result.ok) return failedReply(user, params, result.error, "cancel");
    const current = await liftAndSite(result.value);
    return current ? [replies.cancelled(result.value, current.lift, current.site)] : [];
  }

  /**
   * 按下「結束」（提早結束）：先問「確定今天結束？」。
   * 已取消、已被改派、已提早結束、已經結束、還沒開始或今天已經是最後一天時，直接說明原因，不問確認。
   */
  async function onEndAsk(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const stale = await staleButton(user, params, "end");
    if (stale) return stale;
    const item = await findMine(user, idParam(params, "reservation"));
    if (!item) return [replies.manageFailed("end", "找不到這筆預約")];
    const cannot = cannotEndEarly(now(), item.reservation);
    if (cannot) return [replies.manageFailed("end", cannot.message)];
    return [replies.confirmEndEarly(item, taipeiDate(now()), endConfirmAction(item.reservation), END_KEEP)];
  }

  /** 按下「確認」：今天照算，明天起的日子釋出；問確認之後才被改派的不結束（規則模組鎖住預約後再比對一次車子） */
  async function onEnd(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const reservationId = idParam(params, "reservation");
    if (reservationId === null) return [replies.manageFailed("end", "找不到這筆預約")];
    const stale = await staleButton(user, params, "end");
    if (stale) return stale;
    const before = await findMine(user, reservationId);
    const liftId = idParam(params, "lift");
    const result = await rules.commands.endReservationEarly(asUser(user), reservationId, liftId ?? undefined);
    if (!result.ok) return failedReply(user, params, result.error, "end");
    const today = taipeiDate(now());
    // 釋出的是明天到原本最後一個有效的日子；endDate 是這筆預約原本的結束日，不會因提早結束而改變
    const lastDay = before?.reservation.activeRange?.to ?? result.value.endDate;
    const current = await liftAndSite(result.value);
    return current ? [replies.endedEarly(today, { from: addDaysToDate(today, 1), to: lastDay }, current.lift, current.site)] : [];
  }

  async function onPostback(event: PostbackEvent, lineUserId: string, user: User | null): Promise<LineMessage[]> {
    const params = new URLSearchParams(event.postback.data);
    const action = params.get("action");
    const pickedTrade = action === TRADE_ACTION ? params.get("trade") : null;
    if (!user) {
      const draft = await rules.queries.findRegistrationDraft(lineUserId);
      if (!draft) return [replies.askName()];
      // 首次加入的最後一步：按下工種按鈕
      if (isTrade(pickedTrade)) return register(lineUserId, draft, pickedTrade);
      return askRegistrationStep(draft);
    }
    if (user.status === "disabled") return [replies.disabled()];
    // 缺電話或工種時，點選單任何功能都先引導補填，補完才能繼續使用
    const missing = missingProfileField(user);
    if (missing === "trade" && isTrade(pickedTrade)) return fillProfile(user, { trade: pickedTrade });
    if (missing) return askMissingProfile(missing);
    if (action === TRADE_ACTION) return [replies.tradeAlreadySet()];
    // 待啟用的使用者點選單任何功能，都回覆「尚未啟用」
    if (user.status === "pending") return [replies.notActivated()];
    // 報修選好車或按下「預約」之後改點別的功能：放棄這次報修或預約，之後的文字不會被當成故障描述或備註
    repairDrafts.delete(lineUserId);
    noteDrafts.delete(lineUserId);
    switch (action) {
      case MENU_ACTIONS.reserve:
        return onReserve(event.postback.params?.date);
      case RESERVE_END_ACTION:
        return onReserveEnd(params, event.postback.params?.date);
      case SITE_ACTION:
        return onPickSite(user, params);
      case BOOK_ACTION:
        return onBook(user, lineUserId, params);
      case BOOK_WITHOUT_NOTE_ACTION:
        return onBookWithoutNote(user, params);
      case RESERVE_GIVE_UP_ACTION:
        // 等待中的備註在上面已經清掉
        return [replies.reserveGivenUp()];
      case MENU_ACTIONS.myReservations:
        return onMyReservations(user, params);
      case CANCEL_ACTION:
        return onCancelAsk(user, params);
      case CANCEL_CONFIRM_ACTION:
        return onCancel(user, params);
      case CANCEL_KEEP_ACTION:
        return [replies.cancelKept()];
      case END_ACTION:
        return onEndAsk(user, params);
      case END_CONFIRM_ACTION:
        return onEnd(user, params);
      case END_KEEP_ACTION:
        return [replies.endKept()];
      case MENU_ACTIONS.repair:
        return onRepairMenu(user);
      case REPAIR_FAULT_ACTION:
        return onRepair();
      case UNCHARGED_ACTION:
        return onUncharged(user);
      case UNCHARGED_SITE_ACTION:
        return onUnchargedSite(user, params);
      case UNCHARGED_LIFT_ACTION:
        return onUnchargedLift(user, params);
      case UNCHARGED_CONFIRM_ACTION:
        return onUnchargedConfirm(user, params);
      case UNCHARGED_CANCEL_ACTION:
        return [replies.unchargedCancelled()];
      case REPAIR_SITE_ACTION:
        return onRepairSite(params);
      case REPAIR_LIFT_ACTION:
        return onRepairLift(lineUserId, params);
      case REPAIR_CANCEL_ACTION:
        return [replies.repairCancelled()];
      default:
        return [replies.comingSoon()];
    }
  }

  async function respond(event: WebhookEvent): Promise<LineMessage[]> {
    // 只處理一對一聊天室；群組和聊天室不在 v1 範圍內
    if (event.source.type !== "user") return [];
    const lineUserId = event.source.userId;
    if (event.type === "unfollow") return []; // 封鎖時資料保留不動，也無法回覆
    const user = await rules.queries.findUserByLineUserId(lineUserId);
    switch (event.type) {
      case "follow":
        return onFollow(lineUserId, user);
      case "message":
        return onMessage(event, lineUserId, user);
      case "postback":
        return onPostback(event, lineUserId, user);
      default:
        return [];
    }
  }

  /**
   * 把預約規則模組產生的通知推播給收件的使用者，並替受影響的預約留下發送紀錄，回報每一則的結果。
   * 推播失敗、存紀錄失敗都只寫進伺服器記錄，不丟出錯誤；存紀錄失敗不影響回報的結果。
   */
  async function deliverNotifications(notifications: Notification[]): Promise<DeliveryReport> {
    const results: DeliveryResult[] = [];
    for (const notification of notifications) {
      let result: DeliveryResult["result"] = "sent";
      try {
        const user = await rules.queries.findUser(notification.userId);
        if (!user) throw new Error(`找不到使用者 ${notification.userId}`);
        await client.push(user.lineUserId, notificationMessages(notification, platformUrl, taipeiDate(now())));
      } catch (err) {
        result = "failed";
        console.error("[line] 推播失敗", notification, err);
      }
      const record = "record" in notification ? notification.record : null;
      if (record) await recordDelivery(record, result);
      results.push({ userId: notification.userId, kind: notification.kind, result, reservationIds: record?.reservationIds ?? [] });
    }
    const failed = results.filter((r) => r.result === "failed").length;
    return { delivered: results.length - failed, failed, results };
  }

  async function recordDelivery(record: NotificationRecordTarget, result: DeliveryResult["result"]): Promise<void> {
    try {
      await rules.commands.recordNotificationDelivery(now(), record, result);
    } catch (err) {
      console.error("[line] 存 LINE 通知紀錄失敗", record, result, err);
    }
  }

  async function handleEvent(event: WebhookEvent): Promise<void> {
    const messages = await respond(event);
    if (messages.length > 0 && "replyToken" in event) await client.reply(event.replyToken, messages);
  }

  return {
    /** 處理 LINE 送來的 webhook；rawBody 必須是收到的原始內容，才能驗證簽章。 */
    async handleWebhook(rawBody: string, signature: string | null): Promise<{ status: 200 | 400 | 401 | 503 }> {
      // 沒有設定 Channel secret 時，任何人都能用空字串算出「正確」的簽章，所以一律拒絕
      if (!channelSecret) return { status: 503 };
      if (!verifySignature(rawBody, signature, channelSecret)) return { status: 401 };
      let body: WebhookBody;
      try {
        body = JSON.parse(rawBody) as WebhookBody;
      } catch {
        return { status: 400 };
      }
      if (!body || !Array.isArray(body.events)) return { status: 400 };
      for (const event of body.events) {
        try {
          await handleEvent(event);
        } catch (err) {
          // 一個事件失敗不影響其他事件；仍回應 200，避免 LINE 重送已處理的事件
          console.error("[line] 處理事件失敗", event.type, err);
        }
      }
      return { status: 200 };
    },

    /** 不經簽章驗證直接處理一個事件；只給開發模式使用。 */
    handleEvent,

    /** 把預約規則模組產生的通知推播給收件的使用者，留下發送紀錄並回報每一則的結果；失敗不丟出錯誤。 */
    deliverNotifications,
  };
}

export type LineAdapter = ReturnType<typeof createLineAdapter>;
