import { formatDateLabel, formatRangeLabel, taipeiDate } from "@/lib/taipei-time";
import {
  CANCEL_DEADLINE_MESSAGE,
  checkUserReservableDate,
  missingProfileField,
  userStartWindow,
  userCanCancel,
  type ReservationRules,
} from "@/reservation/rules";
import { isTrade, liftLabel, TRADE_LABEL, TRADES, type LiftDay, type MyReservation, type Notification, type RegistrationDraft, type Site, type Trade, type User } from "@/reservation/types";
import type { LineClient, LineMessage, PostbackAction } from "./client";
import type { MessageEvent, PostbackEvent, WebhookBody, WebhookEvent } from "./events";
import { listLiftLabel } from "./flex";
import { createMemoryRepairDrafts, type RepairDrafts } from "./repair-drafts";
import { createMemoryReservationNoteDrafts, type ReservationNoteDrafts } from "./reservation-note-drafts";
import { replies } from "./replies";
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
const BOOK_ACTION = "book";
/** 問「要加備註嗎？」時，「不用備註」按鈕：直接建立預約 */
const BOOK_WITHOUT_NOTE_ACTION = "book-no-note";
/**
 * 我的預約卡片上的「取消」和預約收據上的「取消預約」：先問「確定取消？」；按「確認」才取消，按「算了」保留。
 * data 帶預約 id、當時的車（lift）和日期（date）：改派會保留同一筆預約 id 但換車，
 * 舊卡片上的按鈕靠 lift 認出已改派；找不到預約時靠 date 說明是過期還是已取消。
 */
const CANCEL_ACTION = "cancel";
const CANCEL_CONFIRM_ACTION = "cancel-confirm";
const CANCEL_KEEP_ACTION = "cancel-keep";
const TRADE_ACTION = "trade";
/** 報修：選廠區、選車、不報修了 */
const REPAIR_SITE_ACTION = "repair-site";
const REPAIR_LIFT_ACTION = "repair-lift";
const REPAIR_CANCEL_ACTION = "repair-cancel";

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

/** 「取消」（我的預約）或「取消預約」（收據）按鈕；label 是「廠區＋編號」 */
export function cancelAction(r: CancelTarget, label: string, buttonLabel = "取消"): PostbackAction {
  return {
    type: "postback",
    label: buttonLabel,
    // date 是結束日：找不到這筆預約時，用來判斷整段是不是已經過了
    data: new URLSearchParams({ action: CANCEL_ACTION, reservation: String(r.id), lift: String(r.liftId), date: r.endDate }).toString(),
    displayText: `${buttonLabel} ${label} · ${formatRangeLabel({ from: r.startDate, to: r.endDate })}`,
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

const CANCEL_KEEP: PostbackAction = {
  type: "postback",
  label: "算了",
  data: new URLSearchParams({ action: CANCEL_KEEP_ACTION }).toString(),
  displayText: "算了",
};

/** 預約收據上的「我的預約」按鈕：和圖文選單的「我的預約」相同 */
const MY_RESERVATIONS: PostbackAction = {
  type: "postback",
  label: "我的預約",
  data: menuPostbackData(MENU_ACTIONS.myReservations),
  displayText: "我的預約",
};

/** 選好日期後，選廠區的按鈕；按鈕文字由 replies 決定 */
function siteAction(site: Site, date: string, label: string): PostbackAction {
  return {
    type: "postback",
    label,
    data: new URLSearchParams({ action: SITE_ACTION, site: String(site.id), date }).toString(),
    displayText: `${site.name} · ${formatDateLabel(date)}`,
  };
}

/** postback data 裡的正整數 id；不正確時回傳 null */
function idParam(params: URLSearchParams, name: string): number | null {
  const id = Number(params.get(name));
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** 車況卡片上的「預約」；按鈕文字要在 LIST_BUTTON_LABEL_MAX 字內，label 用列表的短稱呼（listLiftLabel），30 列的 displayText 才不會撐大泡泡 */
export function bookAction(liftId: number, label: string, date: string): PostbackAction {
  return {
    type: "postback",
    label: "預約",
    data: new URLSearchParams({ action: BOOK_ACTION, lift: String(liftId), date }).toString(),
    displayText: `預約 ${label} · ${formatDateLabel(date)}`,
  };
}

function bookWithoutNoteAction(liftId: number, date: string): PostbackAction {
  return {
    type: "postback",
    label: "不用備註，直接預約",
    data: new URLSearchParams({ action: BOOK_WITHOUT_NOTE_ACTION, lift: String(liftId), date }).toString(),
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

/** 依廠區分組；保留車況的順序（依廠區名稱、再依編號） */
function groupBySite(days: LiftDay[]): { site: Site; days: LiftDay[] }[] {
  const groups = new Map<number, { site: Site; days: LiftDay[] }>();
  for (const day of days) {
    const group = groups.get(day.site.id) ?? { site: day.site, days: [] };
    group.days.push(day);
    groups.set(day.site.id, group);
  }
  return [...groups.values()];
}

function notificationMessages(notification: Notification, platformUrl: string | null): LineMessage[] {
  switch (notification.kind) {
    case "user.activated":
      return [replies.activated(platformUrl)];
    case "reservation.cancelled_by_lift":
      return [replies.cancelledByLift(notification.lift, notification.liftStatus, notification.dates)];
    case "reservation.cancelled_by_manager":
      return [replies.cancelledByManager(notification.range, notification.lift)];
    case "reservation.reassigned":
      return [replies.reassigned(notification.range, notification.from, notification.to)];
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
    // 報修選好車之後，這則文字訊息就是故障描述
    if (repairDrafts.get(lineUserId, now())) return onRepairDescription(user, lineUserId, text);
    // 按下「預約」之後，這則文字訊息就是備註
    if (noteDrafts.get(lineUserId, now())) return onReservationNote(user, lineUserId, text);
    return [replies.useMenu()];
  }

  /** 「報修」：先選廠區（只列出有未除役自走車的廠區） */
  async function onRepair(): Promise<LineMessage[]> {
    const groups = groupBySite(await rules.queries.dayStatus(taipeiDate(now())));
    if (groups.length === 0) return [replies.noLiftsToRepair()];
    return [replies.repairPickSite(groups.map(({ site, days }) => ({ site, lifts: days.length })), repairSiteAction)];
  }

  /** 選好廠區：列出這個廠區每台未除役的自走車，各附一個「報修」按鈕 */
  async function onRepairSite(params: URLSearchParams): Promise<LineMessage[]> {
    const siteId = idParam(params, "site");
    const [days, openRepairs] = await Promise.all([
      siteId === null ? Promise.resolve([]) : rules.queries.dayStatus(taipeiDate(now()), { siteId }),
      rules.queries.openRepairCounts(),
    ]);
    if (days.length === 0) return [replies.noLiftsToRepairAtSite()];
    return [replies.repairPickLift(days, openRepairs, (day) => repairLiftAction(day.lift.id, listLiftLabel(day.site.name, day.lift.code)))];
  }

  /** 選好車：記下這台車，請他輸入故障描述 */
  async function onRepairLift(lineUserId: string, params: URLSearchParams): Promise<LineMessage[]> {
    const liftId = idParam(params, "lift");
    const lift = liftId === null ? null : await rules.queries.findLift(liftId);
    if (!lift || lift.status === "retired") return [replies.repairLiftGone()];
    const site = await rules.queries.findSite(lift.siteId);
    repairDrafts.set(lineUserId, lift.id, now());
    return [replies.askRepairDescription(liftLabel(site?.name ?? "", lift.code), REPAIR_CANCEL)];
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

  /** 選的日期不能預約時（例如隔天才按舊的日期選擇器）：說明原因，再給一個新的日期選擇器 */
  function checkDate(date: string): LineMessage[] | null {
    const at = now();
    const badDate = checkUserReservableDate(at, date);
    if (!badDate) return null;
    return [replies.dateOutOfRange(badDate.message, userStartWindow(at), menuPostbackData(MENU_ACTIONS.reserve))];
  }

  /**
   * 「預約自走車」：圖文選單是固定的，無法每天更新日期選擇器的範圍，
   * 所以先回覆一個範圍在當下算好的日期選擇器；選好日期後（params.date）再請他選廠區。
   */
  async function onReserve(date: string | undefined): Promise<LineMessage[]> {
    if (!date) return [replies.pickDate(userStartWindow(now()), menuPostbackData(MENU_ACTIONS.reserve))];
    const bad = checkDate(date);
    if (bad) return bad;
    // 只列出有未除役自走車的廠區
    const groups = groupBySite(await rules.queries.dayStatus(date));
    if (groups.length === 0) return [replies.noLifts()];
    return [
      replies.pickSite(
        date,
        groups.map(({ site, days }) => ({ site, free: days.filter((d) => d.state === "available").length })),
        (site, label) => siteAction(site, date, label),
      ),
    ];
  }

  /** 選好廠區：回覆那天這個廠區每台未除役自走車的車況卡片 */
  async function onPickSite(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const date = params.get("date") ?? "";
    const bad = checkDate(date);
    if (bad) return bad;
    const siteId = idParam(params, "site");
    const [days, openRepairs] = await Promise.all([
      siteId === null ? Promise.resolve([]) : rules.queries.dayStatus(date, { siteId }),
      rules.queries.openRepairCounts(),
    ]);
    if (days.length === 0) return [replies.noLiftsAtSite()];
    return [
      replies.dayCards(
        date,
        days,
        user.id,
        (day) => bookAction(day.lift.id, listLiftLabel(day.site.name, day.lift.code), date),
        openRepairs,
      ),
    ];
  }

  /** 以這位使用者為操作者、現在時間的指令情境 */
  function asUser(user: User) {
    return { actor: { type: "user" as const, userId: user.id }, channel: "chat" as const, now: now() };
  }

  /** 按下「預約」：先確認現在還能預約，再問「要加備註嗎？」；回覆備註或按「不用備註」後才建立預約 */
  async function onBook(user: User, lineUserId: string, params: URLSearchParams): Promise<LineMessage[]> {
    const liftId = idParam(params, "lift");
    const date = params.get("date") ?? "";
    if (liftId === null) return [replies.reserveFailed("找不到這台自走車")];
    const blocked = await rules.queries.checkReserve(asUser(user), { liftId, startDate: date, endDate: date });
    if (blocked) return [replies.reserveFailed(blocked.message)];
    const lift = await rules.queries.findLift(liftId);
    if (!lift) return [replies.reserveFailed("找不到這台自走車")];
    const site = await rules.queries.findSite(lift.siteId);
    noteDrafts.set(lineUserId, { liftId, date }, now());
    return [replies.askReservationNote(date, liftLabel(site?.name ?? "", lift.code), bookWithoutNoteAction(liftId, date))];
  }

  /** 按「不用備註」：直接建立沒有備註的預約 */
  async function onBookWithoutNote(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const liftId = idParam(params, "lift");
    if (liftId === null) return [replies.reserveFailed("找不到這台自走車")];
    // 聊天室目前一次預約一天（選一段日期的流程見 #73）
    const date = params.get("date") ?? "";
    return reservedReply(await rules.commands.reserve(asUser(user), { liftId, startDate: date, endDate: date }));
  }

  /** 收到備註：建立預約並回覆確認；備註不合格時請他重新輸入 */
  async function onReservationNote(user: User, lineUserId: string, text: string | null): Promise<LineMessage[]> {
    const draft = noteDrafts.get(lineUserId, now());
    if (!draft) return [replies.useMenu()];
    const skip = bookWithoutNoteAction(draft.liftId, draft.date);
    if (text === null || !text.trim()) return [replies.reservationNoteRequired(skip)];
    const result = await rules.commands.reserve(asUser(user), { liftId: draft.liftId, startDate: draft.date, endDate: draft.date, note: text });
    if (!result.ok && result.error.code === "invalid_input") return [replies.reservationNoteInvalid(result.error.message, skip)];
    noteDrafts.delete(lineUserId);
    return reservedReply(result);
  }

  /** 預約的結果：成功時回覆確認（含備註），失敗時回覆原因 */
  async function reservedReply(result: Awaited<ReturnType<ReservationRules["commands"]["reserve"]>>): Promise<LineMessage[]> {
    if (!result.ok) return [replies.reserveFailed(result.error.message)];
    const r = result.value;
    const [lift, site] = await Promise.all([rules.queries.findLift(r.liftId), rules.queries.findSite(r.siteId)]);
    if (!lift || !site) return [];
    // 還在取消期限內（預約日前一天以前）才附「取消預約」；預約當天的收據不附
    const cancel = userCanCancel(now(), r) ? cancelAction(r, liftLabel(site.name, lift.code), "取消預約") : undefined;
    return [replies.reserved(r.startDate, lift, site, r.note, MY_RESERVATIONS, cancel)];
  }

  async function onMyReservations(user: User): Promise<LineMessage[]> {
    const items = await rules.queries.myReservations(user.id, now());
    if (items.length === 0) return [replies.noReservations()];
    return replies.myReservations(items, (item) => cancelAction(item.reservation, liftLabel(item.site.name, item.lift.code)));
  }

  /** 這位使用者「我的預約」裡的這一筆；不在裡面（已取消、已過期、不是他的）時是 undefined */
  async function findMine(user: User, reservationId: number | null) {
    const items = reservationId === null ? [] : await rules.queries.myReservations(user.id, now());
    return items.find((i) => i.reservation.id === reservationId);
  }

  /** 按鈕上記的車（lift）和預約現在的車不同：這筆預約已被改派，舊按鈕不能取消它 */
  function reassignedSince(item: MyReservation, params: URLSearchParams): LineMessage[] | null {
    const liftId = idParam(params, "lift");
    if (liftId === null || liftId === item.reservation.liftId) return null;
    return [replies.cancelReassigned(item.reservation.startDate, item.lift, item.site)];
  }

  /**
   * 按下「取消」（我的預約）或「取消預約」（收據）：先問「確定取消？」。
   * 已經過期、已經取消、已被改派或已過取消期限時，直接說明原因，不問確認。
   */
  async function onCancelAsk(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const item = await findMine(user, idParam(params, "reservation"));
    if (!item) {
      const date = params.get("date");
      if (date && date < taipeiDate(now())) return [replies.cancelFailed("這筆預約的日期已經過了")];
      return [replies.cancelFailed("找不到這筆預約，可能已經取消了")];
    }
    const reassigned = reassignedSince(item, params);
    if (reassigned) return reassigned;
    if (!item.cancellable) return [replies.cancelFailed(CANCEL_DEADLINE_MESSAGE)];
    return [replies.confirmCancel(item, cancelConfirmAction(item.reservation), CANCEL_KEEP)];
  }

  /**
   * 按下「確認」：真的取消；問確認之後才被改派的，同樣不取消。
   * 按鈕上的車交給規則模組在鎖住預約後再比對一次，管理者在這段期間改派的也不會被取消。
   */
  async function onCancel(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const reservationId = idParam(params, "reservation");
    if (reservationId === null) return [replies.cancelFailed("找不到這筆預約")];
    const item = await findMine(user, reservationId);
    const reassigned = item ? reassignedSince(item, params) : null;
    if (reassigned) return reassigned;
    const liftId = idParam(params, "lift");
    const result = await rules.commands.cancelReservation(asUser(user), reservationId, liftId ?? undefined);
    if (!result.ok) {
      if (result.error.code === "reservation_reassigned") {
        const moved = await findMine(user, reservationId);
        if (moved) return [replies.cancelReassigned(moved.reservation.startDate, moved.lift, moved.site)];
      }
      return [replies.cancelFailed(result.error.message)];
    }
    const [lift, site] = await Promise.all([
      rules.queries.findLift(result.value.liftId),
      rules.queries.findSite(result.value.siteId),
    ]);
    return lift && site ? [replies.cancelled(result.value, lift, site)] : [];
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
      case SITE_ACTION:
        return onPickSite(user, params);
      case BOOK_ACTION:
        return onBook(user, lineUserId, params);
      case BOOK_WITHOUT_NOTE_ACTION:
        return onBookWithoutNote(user, params);
      case MENU_ACTIONS.myReservations:
        return onMyReservations(user);
      case CANCEL_ACTION:
        return onCancelAsk(user, params);
      case CANCEL_CONFIRM_ACTION:
        return onCancel(user, params);
      case CANCEL_KEEP_ACTION:
        return [replies.cancelKept()];
      case MENU_ACTIONS.repair:
        return onRepair();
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

    /** 把預約規則模組產生的通知推播給收件的使用者。推播失敗只記錄，不丟出錯誤。 */
    async deliverNotifications(notifications: Notification[]): Promise<{ delivered: number; failed: number }> {
      let delivered = 0;
      let failed = 0;
      for (const notification of notifications) {
        try {
          const user = await rules.queries.findUser(notification.userId);
          if (!user) throw new Error(`找不到使用者 ${notification.userId}`);
          await client.push(user.lineUserId, notificationMessages(notification, platformUrl));
          delivered++;
        } catch (err) {
          failed++;
          console.error("[line] 推播失敗", notification, err);
        }
      }
      return { delivered, failed };
    },
  };
}

export type LineAdapter = ReturnType<typeof createLineAdapter>;
