import { formatDateLabel, formatDatesLabel, formatMonthDay, formatRangeLabel } from "@/lib/taipei-time";
import { dayCount } from "@/reservation/reservation-days";
import {
  UNCHARGED_MONTHLY_LIMIT,
  LIFT_STATUS_LABEL,
  liftCodeLabel,
  liftLabel,
  liftSerialLabel,
  type DateRange,
  type Lift,
  DAY_CANCEL_REASONS,
  type DayCancelReason,
  type LiftCancelCause,
  type LiftDay,
  type MyReservation,
  type RangeAvailableLift,
  type ReservationDay,
  type Reservation,
  TRADE_LABEL,
  type Site,
  type User,
} from "@/reservation/types";
import { PHONE_EXAMPLE } from "@/reservation/phone";
import type { UnchargedCandidate, UnchargedPreview } from "@/reservation/rules";
import type {
  DatePickerAction,
  FlexBubble,
  FlexComponent,
  FlexMessage,
  LineMessage,
  PostbackAction,
  TextMessage,
  UriAction,
} from "./client";
import { button, card, COLOR, field, flex, fullWidthButtonLabel, FULL_WIDTH_BUTTON_LABEL_MAX, LINE_LIMITS, LIST_TEXT_MAX, listLiftLabel, listRow, textWithQuickReply, truncate, vbox } from "./flex";

// 官方帳號回覆和推播的訊息。集中在這裡，方便之後統一調整語氣。
// 訊息型態見 docs/spec.md 4.4：選項用快速回覆，車況、收據、我的預約、推播用 Flex。

const text = (t: string): TextMessage => ({ type: "text", text: t });

/** 選車卡片上面的提醒最多列出幾筆已經有的預約 */
export const RESERVED_REMINDER_MAX = 5;

/** 我的預約一次回覆最多幾筆：留一則訊息給「第幾筆、下一頁」，其餘每則一組輪播 */
export const MY_RESERVATIONS_PAGE_SIZE = (LINE_LIMITS.messages - 1) * LINE_LIMITS.carouselBubbles;

/** 一段日期的說明：只有一天時是那一天，例如「12/20（六）」；否則附上天數，例如「12/20（六）–12/25（四），共 6 天」 */
export function formatPeriodLabel(range: DateRange): string {
  return range.from === range.to ? formatDateLabel(range.from) : `${formatRangeLabel(range)}，共 ${dayCount(range)} 天`;
}

/** 一串日期的說明加上天數：連續的日子合成一段，例如「12/13（日）–12/16（三），共 4 天」；只有一天時只寫那一天 */
function datesWithCount(dates: readonly string[]): string {
  const count = new Set(dates).size;
  return count === 1 ? formatDatesLabel(dates) : `${formatDatesLabel(dates)}，共 ${count} 天`;
}

/**
 * 一段預約的日期：只有一天時是那一天，否則是開始日到結束日加上天數。
 * 用有效的日子（提早結束或管理者取消了其中幾天時，只算還有效的）；全部取消時用原本的開始日和結束日。
 */
function reservationPeriod(r: Pick<Reservation, "startDate" | "endDate" | "activeRange">): string {
  return formatPeriodLabel(r.activeRange ?? { from: r.startDate, to: r.endDate });
}


/** 未充電回報的選車列表上，今天回報過、或可以記給的人都已經有人回報的車的標示 */
const UNCHARGED_REPORTED_LABEL = "已回報";

/** 未充電回報確認卡上的內容 */
type UnchargedCard = { lift: Pick<Lift, "serialNumber" | "name">; site: Pick<Site, "name">; usageDate: string; user: Pick<User, "name"> };

/** 選擇記給誰的卡片上，使用日已經有人回報、不能選的人的標示 */
const UNCHARGED_CANDIDATE_REPORTED = "已有人回報";

/** 有待處理報修的車，車況卡片上的標示；仍然可以預約 */
const REPAIR_REPORTED_LABEL = "已有人報修";

const ASK_PHONE = `請回覆你的手機或電話號碼，例如 ${PHONE_EXAMPLE}。`;

/** 預約流程的日期選擇器；giveUp 是「算了」 */
function datePicker(prompt: string, range: DateRange, data: string, giveUp: PostbackAction): TextMessage {
  const action: DatePickerAction = {
    type: "datetimepicker",
    label: "選擇日期",
    data,
    mode: "date",
    initial: range.from,
    min: range.from,
    max: range.to,
  };
  return textWithQuickReply(`${prompt}\n可以選 ${formatDateLabel(range.from)} 到 ${formatDateLabel(range.to)}。`, [action, giveUp]);
}

/** 把卡片分成幾組輪播；超過一次回覆的上限時，只回覆前面的 */
function carousels(altText: string, bubbles: FlexBubble[]): LineMessage[] {
  const messages: LineMessage[] = [];
  for (let i = 0; i < bubbles.length && messages.length < LINE_LIMITS.messages; i += LINE_LIMITS.carouselBubbles) {
    messages.push(flex(altText, { type: "carousel", contents: bubbles.slice(i, i + LINE_LIMITS.carouselBubbles) }));
  }
  return messages;
}

/**
 * 從幾個選項裡選一個（選廠區）：按鈕不超過 13 個時用快速回覆；
 * 超過時改用一張附按鈕的 Flex 卡片，免得有選項放不下；卡片上的按鈕文字截在 FULL_WIDTH_BUTTON_LABEL_MAX 字內。
 * label 依按鈕種類的上限組好文字。
 * giveUp（「算了」）排在所有選項後面，也算一個按鈕：有它時最多 12 個選項用快速回覆。
 */
function choose<T>(
  prompt: string,
  altText: string,
  options: T[],
  label: (option: T, max: number) => string,
  action: (option: T, label: string) => PostbackAction,
  style: (option: T) => "primary" | "secondary" = () => "secondary",
  giveUp?: PostbackAction,
): LineMessage {
  const last = giveUp ? [giveUp] : [];
  if (options.length + last.length <= LINE_LIMITS.quickReplyItems) {
    return textWithQuickReply(prompt, [...options.map((o) => action(o, label(o, LINE_LIMITS.quickReplyLabel))), ...last]);
  }
  return flex(altText, {
    type: "bubble",
    size: "mega",
    body: vbox([{ type: "text", text: prompt, size: "sm", color: COLOR.text, wrap: true }]),
    footer: vbox(
      [
        ...options.map((o) => {
          const s = style(o);
          // 不用 LINE 的 40 字上限：按鈕寬度放不下時，手機 LINE 會把結尾的台數截成「…」
          return button(action(o, label(o, FULL_WIDTH_BUTTON_LABEL_MAX)), { style: s, ...(s === "primary" ? { color: COLOR.primary } : {}) });
        }),
        ...last.map((a) => button(a, { style: "secondary" })),
      ],
      { spacing: "sm" },
    ),
  });
}

/** 名稱加上「（N 台）」之類的後綴；名稱太長時截斷名稱，後綴保持完整 */
function labelWithSuffix(name: string, suffix: string, max: number): string {
  return truncate(name, max - [...suffix].length) + suffix;
}

/** 一張泡泡的列表：標題區（日期、廠區、摘要）加上每台車一列 */
function listBubble(heading: FlexComponent[], rows: FlexComponent[]): FlexBubble {
  return {
    type: "bubble",
    size: "mega",
    header: vbox(heading, { spacing: "xs" }),
    body: vbox(rows, { spacing: "md" }),
  };
}

/** 我的預約的一張卡片：日期範圍（含天數）、「廠區＋出廠序號」、車名、備註；有按鈕（取消或結束）時放在下面 */
function myReservationCard(item: MyReservation, manage: (item: MyReservation) => PostbackAction | undefined): FlexBubble {
  const { reservation, lift, site } = item;
  const action = manage(item);
  const body: FlexComponent[] = [
    { type: "text", text: reservationPeriod(reservation), weight: "bold", size: "md", color: COLOR.primary, wrap: true },
    // 廠區是預約當時的廠區，出廠序號是車子現在的
    { type: "text", text: liftSerialLabel(site.name, lift.serialNumber), weight: "bold", size: "xl", color: COLOR.text, wrap: true },
    { type: "text", text: lift.name, size: "sm", color: COLOR.muted, wrap: true },
  ];
  if (reservation.note) {
    body.push({ type: "text", text: `備註：${reservation.note}`, size: "sm", color: COLOR.text, wrap: true });
  }
  if (!action) {
    // 沒有按鈕：已經開始、今天是最後一天（還沒開始的一定還能取消）
    body.push(
      { type: "separator", margin: "md" },
      { type: "text", text: LAST_DAY_MESSAGE, size: "xs", color: COLOR.muted, wrap: true },
    );
  }
  return {
    type: "bubble",
    size: "kilo",
    body: vbox(body, { spacing: "sm" }),
    ...(action ? { footer: vbox([button(action, { style: "secondary", color: COLOR.danger })]) } : {}),
  };
}

/** 我的預約上，今天是最後一天的預約（不能取消也不能提早結束）的說明 */
const LAST_DAY_MESSAGE = "今天是最後一天，不能取消或提早結束；如需更改請聯絡管理者";

/** 使用者對自己預約的操作：整段取消、提早結束；失敗訊息依操作開頭 */
export type ManageOp = "cancel" | "end";

const MANAGE_FAILED: Record<ManageOp, string> = { cancel: "取消失敗", end: "提早結束失敗" };

/** 舊按鈕的說明：每一天都取消時，依 DAY_CANCEL_REASONS 的順序取第一個出現的取消原因 */
const CANCELLED_BECAUSE: Record<DayCancelReason, string> = {
  user_cancelled: "這筆預約已經取消了",
  manager_cancelled: "這筆預約已被管理者取消",
  ended_early: "這筆預約已經提早結束了",
  maintenance: "這筆預約因為自走車維修中已被取消",
  retired: "這筆預約因為自走車除役已被取消",
  user_disabled: "這筆預約已被取消",
  lift_moved: "這筆預約因為自走車換到別的廠區已被取消",
};

/** 推播：自走車連帶取消預約的原因 */
const LIFT_CANCEL_REASON: Record<LiftCancelCause, string> = {
  maintenance: "進廠維修",
  retired: "已除役",
  moved: "換到別的廠區",
};

type NotifiedLift = Pick<Lift, "code" | "name"> & { siteName: string };

/** 推播裡自走車的完整稱呼：「廠區＋車號（名稱）」；使用者自己操作時看到的訊息改用「廠區＋出廠序號」（liftSerialLabel），推播還沒改 */
const fullLiftLabel = (siteName: string, code: string | null, name: string) => `${liftLabel(siteName, code)}（${name}）`;

export const replies = {
  askName: () => text("歡迎加入自走車預約！\n請回覆你的名字，讓管理者知道你是誰。"),
  askNameAgain: () => text("請回覆你的名字（傳一則文字訊息），讓管理者知道你是誰。"),
  invalidName: (reason: string) => text(`${reason}，請重新回覆你的名字。`),
  /** 首次加入的第二步 */
  askPhone: (name: string) => text(`謝謝你，${name}！\n${ASK_PHONE}`),
  invalidPhone: (reason: string) => text(`${reason}。\n${ASK_PHONE}`),
  /** 首次加入的第三步，也用於補填工種：快速回覆選工種 */
  askTrade: (actions: PostbackAction[]) => textWithQuickReply("請選擇你的工種（按下方的按鈕）。", actions),
  pickTradeWithButtons: () => text("請按下方的按鈕選擇你的工種。"),
  registered: (user: User) =>
    text(
      `謝謝你，${user.name}！\n` +
        (user.phone && user.trade ? `電話：${user.phone}\n工種：${TRADE_LABEL[user.trade]}\n` : "") +
        "已送出，等管理者啟用。啟用後會通知你。",
    ),
  welcomeBackRegistering: () => text("歡迎回來！你的資料還沒填完，請接著填寫。"),
  welcomeBack: (user: User) => text(`歡迎回來，${user.name}！`),
  /** 已經加入、但缺電話或工種的使用者：補完才能繼續使用 */
  profileMissingPhone: () => text(`使用前請先補填你的電話。\n${ASK_PHONE}`),
  profileMissingTrade: () => text("使用前請先補填你的工種。"),
  profileCompleted: (user: User) =>
    text(
      user.status === "active"
        ? "資料已補齊，謝謝！\n現在可以點下方選單繼續使用。"
        : "資料已補齊，謝謝！\n你的資料已送出，等管理者啟用。啟用後會通知你。",
    ),
  tradeAlreadySet: () => text("你的工種已經填過了，如需修改請聯絡管理者。"),
  text,
  stillPending: (user: User) => text(`${user.name}，你的資料已送出，等管理者啟用。啟用後會通知你。`),
  welcomeBackPending: (user: User) => text(`歡迎回來，${user.name}！\n你的資料已送出，等管理者啟用。啟用後會通知你。`),
  welcomeBackActive: (user: User) => text(`歡迎回來，${user.name}！\n點下方選單就能預約自走車。`),
  welcomeBackDisabled: (user: User) => text(`歡迎回來，${user.name}。\n你的帳號已停用，如有需要請聯絡管理者。`),
  notActivated: () => text("尚未啟用，請等管理者啟用後再使用。"),
  disabled: () => text("你的帳號已停用，如有需要請聯絡管理者。"),
  useMenu: () => text("請使用下方選單操作：「預約自走車」、「我的預約」或「報修」；「開啟平台」可以查看可預約的自走車。"),
  comingSoon: () => text("這個功能即將開放，敬請期待。"),

  /** 點「預約自走車」：快速回覆的日期選擇器；預約流程各步驟的 giveUp 是「算了」，放棄這次預約 */
  pickDate: (range: DateRange, data: string, giveUp: PostbackAction) =>
    datePicker("請選擇開始日（按下方的「選擇日期」）。", range, data, giveUp),
  /** 選好開始日後：快速回覆選結束日的日期選擇器 */
  pickEndDate: (start: string, range: DateRange, data: string, giveUp: PostbackAction) =>
    datePicker(`開始日：${formatDateLabel(start)}\n請選擇結束日（按下方的「選擇日期」）；只用一天的話，選同一天。`, range, data, giveUp),
  /** 選的日期不能預約：說明原因，再給一次日期選擇器 */
  dateOutOfRange: (reason: string, range: DateRange, data: string, giveUp: PostbackAction) =>
    datePicker(`${reason}，請重新選擇日期。`, range, data, giveUp),
  noLifts: () => text("目前沒有自走車可以預約，如有需要請聯絡管理者。"),
  noLiftsAtSite: () => text("這個廠區目前沒有自走車可以預約，請重新點「預約自走車」選擇其他廠區。"),

  /** 選好結束日後：說明原因，再給一次選結束日的日期選擇器 */
  endDateOutOfRange: (reason: string, range: DateRange, data: string, giveUp: PostbackAction) =>
    datePicker(`${reason}，請重新選擇結束日。`, range, data, giveUp),
  /**
   * 選車卡片上面的提醒：自己在選的日期裡已經有預約（仍然可以再預約別台），寫出已經預約的日期和車。
   * 最多列 RESERVED_REMINDER_MAX 筆，其餘寫「等 N 筆」，讓文字留在 LINE 的長度上限內
   */
  alreadyReservedReminder: (held: { item: MyReservation; dates: string[] }[]) => {
    const listed = held
      .slice(0, RESERVED_REMINDER_MAX)
      .map(({ item, dates }) => `${formatDatesLabel(dates)}已經預約了 ${liftSerialLabel(item.site.name, item.lift.serialNumber)}`)
      .join("、");
    const rest = held.length > RESERVED_REMINDER_MAX ? `，等 ${held.length} 筆預約` : "";
    return text(`提醒：你在 ${listed}${rest}。`);
  },

  /** 選好結束日後：快速回覆選廠區，附上整段都可以預約的台數 */
  pickSite: (
    range: DateRange,
    sites: { site: Site; free: number }[],
    action: (site: Site, label: string) => PostbackAction,
    giveUp: PostbackAction,
  ): LineMessage =>
    choose(
      `${formatPeriodLabel(range)}：請選擇廠區。`,
      `${formatPeriodLabel(range)}：請選擇廠區`,
      sites,
      ({ site, free }, max) => labelWithSuffix(site.name, free > 0 ? `（${free} 台可預約）` : "（已無空車）", max),
      ({ site }, label) => action(site, label),
      // 已無空車的廠區仍然可以點進去看車況（誰預約了、哪台維修中）
      ({ free }) => (free > 0 ? "primary" : "secondary"),
      giveUp,
    ),

  /** 這個廠區沒有任何車在這段日期整段都可以預約 */
  noLiftsForRange: (site: Pick<Site, "name">, range: DateRange) =>
    text(`${site.name}在 ${formatPeriodLabel(range)}沒有自走車整段都可以預約。\n請重新點「預約自走車」換別的日期或廠區。`),

  /** 按了收據上的「同一段日期再預約一台」，這個廠區這段日期已經沒有空車 */
  noLiftsForAnother: (site: Pick<Site, "name">, range: DateRange) =>
    text(`${site.name}在 ${formatRangeLabel(range)}已經沒有空車了。\n要再預約一台，請重新點「預約自走車」改選別的廠區。`),

  /**
   * 選車卡片：一張泡泡列出這個廠區這段日期整段都可以預約的車，每台一列，各附「預約」按鈕；
   * 有待處理報修的車標示「已有人報修」（黃），仍然可以預約。
   */
  liftCards(range: DateRange, lifts: RangeAvailableLift[], book: (lift: RangeAvailableLift) => PostbackAction): FlexMessage {
    const site = lifts[0]?.site.name ?? "";
    const rows = lifts.map((l) =>
      listRow({
        title: listLiftLabel(l.site.name, l.lift.serialNumber),
        subtitle: truncate(l.lift.name, LIST_TEXT_MAX.name),
        status: l.openRepairs > 0
          ? { label: REPAIR_REPORTED_LABEL, color: COLOR.warn }
          : { label: LIFT_STATUS_LABEL.available, color: COLOR.ok },
        action: book(l),
        actionColor: COLOR.ok,
      }),
    );
    return flex(
      `${formatPeriodLabel(range)} ${site}可以預約的自走車：${lifts.length} 台`,
      listBubble(
        [
          // 往回捲動對話時，也看得出是哪一段日期
          { type: "text", text: formatPeriodLabel(range), size: "sm", weight: "bold", color: COLOR.primary, wrap: true },
          { type: "text", text: `${site} 可以預約的自走車`, size: "lg", weight: "bold", color: COLOR.text, wrap: true },
          { type: "text", text: `整段都可以預約：${lifts.length} 台`, size: "xs", color: COLOR.muted },
        ],
        rows,
      ),
    );
  },

  /** 按下「預約」後：問要不要加備註，快速回覆「不用備註」（直接預約）和「算了」（不預約） */
  askReservationNote: (range: DateRange, label: string, skip: PostbackAction, giveUp: PostbackAction) =>
    textWithQuickReply(
      `預約 ${label} · ${formatPeriodLabel(range)}\n要加備註嗎？\n要加的話，直接回覆一則文字訊息；不用的話，按下方的「不用備註」直接預約；不預約了的話，按「算了」。`,
      [skip, giveUp],
    ),
  reservationNoteRequired: (skip: PostbackAction, giveUp: PostbackAction) =>
    textWithQuickReply("請用文字回覆備註；不用備註的話，按下方的「不用備註」直接預約；不預約了的話，按「算了」。", [skip, giveUp]),
  reservationNoteInvalid: (reason: string, skip: PostbackAction, giveUp: PostbackAction) =>
    textWithQuickReply(`${reason}，請重新輸入備註；不用備註的話，按下方的「不用備註」直接預約；不預約了的話，按「算了」。`, [skip, giveUp]),
  /** 預約流程中按「算了」：還沒有建立預約，不用再確認。選廠區的卡片會留在聊天室，預約成功後仍按得到，所以寫明不影響已經成立的預約 */
  reserveGivenUp: () => text("好的，這次不預約了，已經成立的預約不受影響。要預約時，請重新點「預約自走車」。"),

  /**
   * 預約成功的收據：日期範圍（含天數）、廠區、自走車、備註，附「我的預約」和「同一段日期再預約一台」（another）按鈕；
   * 呼叫端給了 action 時（期限內的「取消預約」，或已經開始時的「結束」），在下面再附這個按鈕
   */
  reserved: (
    reservation: Reservation,
    lift: Lift,
    site: Site,
    myReservations: PostbackAction,
    another: PostbackAction,
    action?: PostbackAction,
  ): FlexMessage => {
    const period = reservationPeriod(reservation);
    const rows = [
      field("日期", period),
      field("廠區", site.name),
      field("自走車", lift.serialNumber),
    ];
    if (reservation.note) rows.push(field("備註", reservation.note));
    return flex(
      `預約成功：${period} ${liftSerialLabel(site.name, lift.serialNumber)}`,
      card({
        title: "預約成功",
        color: COLOR.ok,
        body: rows,
        buttons: [
          button(myReservations, { style: "secondary" }),
          button(another, { style: "secondary" }),
          ...(action ? [button(action, { style: "secondary", color: COLOR.danger })] : []),
        ],
        stackButtons: true,
      }),
    );
  },
  reserveFailed: (reason: string) => text(`預約失敗：${reason}`),
  /** 預約文字指定的車或日期不能預約：附「看其他空車」（日期不能預約時不附）和「算了」 */
  reservationTextFailed: (reason: string, actions: PostbackAction[]) => textWithQuickReply(`預約失敗：${reason}`, actions),
  /** 預約文字看不懂車或日期 */
  reservationTextNotUnderstood: () => text("看不懂這段預約內容。\n請回平台重新選擇自走車，或點下方選單的「預約自走車」。"),

  noReservations: () => text("你目前沒有預約。\n點下方選單的「預約自走車」開始預約。"),
  /**
   * 我的預約：輪播，一段預約一張；期限前的附「取消」，已經開始、不是最後一天的附「結束」。
   * 一次回覆放不下全部時，呼叫端只給這一頁的 items，並給 page：全部的筆數、這一頁從第幾筆開始，
   * 還有下一頁時再給「下一頁」按鈕（放在最後一則文字的快速回覆）
   */
  myReservations: (
    items: MyReservation[],
    manage: (item: MyReservation) => PostbackAction | undefined,
    page?: { total: number; from: number; next: PostbackAction | null },
  ): LineMessage[] => {
    const total = page?.total ?? items.length;
    const cards = carousels(`我的預約：共 ${total} 筆`, items.map((item) => myReservationCard(item, manage)));
    if (!page) return cards;
    const shown = `第 ${page.from}–${page.from + items.length - 1} 筆，共 ${total} 筆。`;
    return [
      ...cards,
      page.next ? textWithQuickReply(`${shown}按下方的「下一頁」看後面的預約。`, [page.next]) : text(shown),
    ];
  },
  /** 按下「取消」後先確認；按「確認」才整段取消，按「算了」保留 */
  confirmCancel: (item: MyReservation, confirm: PostbackAction, keep: PostbackAction): FlexMessage => {
    const { reservation, lift, site } = item;
    const period = reservationPeriod(reservation);
    const rows = [
      field("日期", period),
      field("自走車", liftSerialLabel(site.name, lift.serialNumber)),
    ];
    if (reservation.note) rows.push(field("備註", reservation.note));
    return flex(
      `確定取消 ${period} ${liftSerialLabel(site.name, lift.serialNumber)} 的預約？`,
      card({
        title: "確定取消？",
        subtitle: "整段都會取消，這台車會開放給其他人預約",
        color: COLOR.danger,
        body: rows,
        buttons: [
          button(confirm, { style: "primary", color: COLOR.danger, flex: 1 }),
          button(keep, { style: "secondary", flex: 1 }),
        ],
      }),
    );
  },
  cancelKept: () => text("好的，預約保留，沒有取消。"),
  cancelled: (reservation: Reservation, lift: Lift, site: Site) =>
    text(
      `已取消預約。\n日期：${formatPeriodLabel({ from: reservation.startDate, to: reservation.endDate })}\n` +
        `自走車：${liftSerialLabel(site.name, lift.serialNumber)}`,
    ),
  cancelFailed: (reason: string) => text(`${MANAGE_FAILED.cancel}：${reason}`),
  /** 取消或提早結束失敗：說明原因 */
  manageFailed: (op: ManageOp, reason: string) => text(`${MANAGE_FAILED[op]}：${reason}`),

  /** 按下「結束」後先確認；按「確認」才提早結束（今天照算，明天起釋出），按「算了」保留 */
  confirmEndEarly: (item: MyReservation, today: string, confirm: PostbackAction, keep: PostbackAction): FlexMessage => {
    const { reservation, lift, site } = item;
    const period = reservationPeriod(reservation);
    return flex(
      `確定今天結束 ${period} ${liftSerialLabel(site.name, lift.serialNumber)} 的預約？`,
      card({
        title: "確定今天結束？",
        subtitle: `今天 ${formatDateLabel(today)} 照常使用，明天起的日子會開放給其他人預約`,
        color: COLOR.danger,
        body: [field("日期", period), field("自走車", liftSerialLabel(site.name, lift.serialNumber))],
        buttons: [
          button(confirm, { style: "primary", color: COLOR.danger, flex: 1 }),
          button(keep, { style: "secondary", flex: 1 }),
        ],
      }),
    );
  },
  endKept: () => text("好的，預約保留，沒有結束。"),
  /** 提早結束的確認：今天是最後一天，released 是釋出的日子 */
  endedEarly: (today: string, released: DateRange, lift: Lift, site: Site) =>
    text(
      `已提早結束預約。\n今天 ${formatDateLabel(today)}是最後一天，照常使用 ${liftSerialLabel(site.name, lift.serialNumber)}。\n` +
        `${formatRangeLabel(released)} 已釋出，開放給其他人預約。`,
    ),

  /** 舊收據或舊卡片上的按鈕：這筆預約已被管理者改派到別台車，不取消也不結束 */
  reassignedSince: (op: ManageOp, reservation: Reservation, lift: Pick<Lift, "serialNumber"> | null, site: Pick<Site, "name"> | null) =>
    text(
      `${MANAGE_FAILED[op]}：你 ${reservationPeriod(reservation)}的預約已被管理者改派到 ${liftSerialLabel(site?.name ?? "", lift?.serialNumber ?? "")}，` +
        "這張卡片上的車已經不是你的預約。請到「我的預約」確認後再操作。",
    ),
  /** 舊按鈕：這筆預約每一天都取消了，說明被誰取消 */
  reservationCancelled: (reservation: Reservation, days: Pick<ReservationDay, "cancelReason">[]) => {
    const reasons = days.flatMap((d) => (d.cancelReason ? [d.cancelReason] : []));
    const reason = DAY_CANCEL_REASONS.find((r) => reasons.includes(r)) ?? "user_cancelled";
    return text(`${CANCELLED_BECAUSE[reason]}（${formatPeriodLabel({ from: reservation.startDate, to: reservation.endDate })}）。`);
  },
  /** 舊按鈕：這筆預約已經提早結束；lastDay 是最後一天 */
  reservationEndedEarly: (lastDay: string, today: string) =>
    text(
      lastDay === today
        ? `這筆預約已經提早結束了，今天 ${formatDateLabel(today)}是最後一天。`
        : `這筆預約已經提早結束了，最後一天是 ${formatDateLabel(lastDay)}。`,
    ),
  /** 舊按鈕：這筆預約的日子都過了 */
  reservationEnded: (reservation: Reservation) => text(`這筆預約已經結束了（${reservationPeriod(reservation)}）。`),

  /** 推播：預約的自走車被設成維修中、已除役或換廠區，這些日子（今天起）的預約已被取消；lift 是原本的廠區和車號 */
  cancelledByLift: (lift: NotifiedLift, cause: LiftCancelCause, dates: string[]): FlexMessage => {
    const reason = LIFT_CANCEL_REASON[cause];
    const label = liftLabel(lift.siteName, lift.code);
    const days = datesWithCount(dates);
    return flex(
      `你預約的自走車 ${label} ${reason}，${days}的預約已被取消`,
      card({
        title: "預約已取消",
        subtitle: `自走車${reason}`,
        color: COLOR.danger,
        body: [
          field("自走車", fullLiftLabel(lift.siteName, lift.code, lift.name)),
          field("取消的日子", days),
          { type: "separator", margin: "md" },
          {
            type: "text",
            text: "請點下方選單的「預約自走車」改訂別台，如有需要請聯絡管理者。",
            size: "xs",
            color: COLOR.muted,
            wrap: true,
          },
        ],
      }),
    );
  },
  /** 推播：管理者在平台替他補登了一筆預約；range 是整段日期（包括已經過去的日子），note 是空字串時不列備註 */
  reservedByManager: (range: DateRange, lift: NotifiedLift, note: string, myReservations: PostbackAction): FlexMessage => {
    const rows = [
      field("日期", formatPeriodLabel(range)),
      field("廠區", lift.siteName),
      field("自走車", `${liftCodeLabel(lift.code)}（${lift.name}）`),
    ];
    if (note) rows.push(field("備註", note));
    return flex(
      `管理者已幫你預約 ${formatPeriodLabel(range)}：${liftLabel(lift.siteName, lift.code)}`,
      card({
        title: "預約成功",
        subtitle: "管理者已幫你預約",
        color: COLOR.ok,
        body: rows,
        buttons: [button(myReservations, { style: "secondary" })],
      }),
    );
  },
  /** 推播：管理者取消了他的預約（整段或其中幾天）；range 是被取消的日子 */
  cancelledByManager: (range: DateRange, lift: NotifiedLift): FlexMessage =>
    flex(
      `管理者已取消你 ${formatPeriodLabel(range)}的預約（${liftLabel(lift.siteName, lift.code)}）`,
      card({
        title: "預約已被管理者取消",
        color: COLOR.danger,
        body: [
          field("取消的日子", formatPeriodLabel(range)),
          field("自走車", fullLiftLabel(lift.siteName, lift.code, lift.name)),
          { type: "separator", margin: "md" },
          { type: "text", text: "如有疑問請聯絡管理者。", size: "xs", color: COLOR.muted, wrap: true },
        ],
      }),
    ),
  /** 推播：管理者把他的預約（整段或其中幾天）改派到另一台車，可能在別的廠區；寫出「原廠區 原車號 → 新廠區 新車號」 */
  reassigned: (range: DateRange, from: NotifiedLift, to: NotifiedLift): FlexMessage => {
    const change = `${liftLabel(from.siteName, from.code)} → ${liftLabel(to.siteName, to.code)}`;
    return flex(
      `管理者已改派你 ${formatPeriodLabel(range)}的預約：${change}`,
      card({
        title: "預約已改派",
        color: COLOR.primary,
        body: [
          field("改派的日子", formatPeriodLabel(range)),
          field("改派", change, COLOR.primary),
          field("新的車", to.name),
          { type: "separator", margin: "md" },
          { type: "text", text: "這幾天請使用新的自走車，如有疑問請聯絡管理者。", size: "xs", color: COLOR.muted, wrap: true },
        ],
      }),
    );
  },

  /** 報修的第一步：快速回覆選廠區；每個有未除役自走車的廠區一個按鈕 */
  repairPickSite: (sites: { site: Site; lifts: number }[], action: (site: Site, label: string) => PostbackAction): LineMessage =>
    choose(
      "報修：故障的自走車在哪個廠區？",
      "報修：請選擇廠區",
      sites,
      ({ site, lifts }, max) => labelWithSuffix(site.name, `（${lifts} 台）`, max),
      ({ site }, label) => action(site, label),
    ),
  noLiftsToRepair: () => text("目前沒有自走車可以報修。"),
  noLiftsToRepairAtSite: () => text("這個廠區目前沒有自走車，請重新點「報修」選擇其他廠區。"),

  /** 報修的第二步：一張泡泡列出這個廠區每台未除役的車，各附「報修」按鈕；維修中和已有人報修的標示出來 */
  repairPickLift(days: LiftDay[], openRepairs: Record<number, number>, action: (day: LiftDay) => PostbackAction): FlexMessage {
    const site = days[0]?.site.name ?? "";
    const rows = days.map((day) => {
      const maintenance = day.lift.status === "maintenance";
      const reported = (openRepairs[day.lift.id] ?? 0) > 0;
      return listRow({
        title: listLiftLabel(day.site.name, day.lift.serialNumber),
        subtitle: truncate(day.lift.name, LIST_TEXT_MAX.name),
        // 維修中又有人報修時併成一行，少一個文字元件
        status: maintenance
          ? reported
            ? { label: `${LIFT_STATUS_LABEL.maintenance}・${REPAIR_REPORTED_LABEL}`, color: COLOR.danger, wrap: true }
            : { label: LIFT_STATUS_LABEL.maintenance, color: COLOR.danger }
          : reported
            ? { label: REPAIR_REPORTED_LABEL, color: COLOR.warn }
            : undefined,
        action: action(day),
        actionColor: COLOR.danger,
      });
    });
    return flex(
      `報修：請選擇${site}的自走車`,
      listBubble(
        [
          { type: "text", text: "報修", size: "sm", weight: "bold", color: COLOR.danger },
          { type: "text", text: `${site} 哪一台故障了？`, size: "lg", weight: "bold", color: COLOR.text, wrap: true },
        ],
        rows,
      ),
    );
  },
  repairLiftGone: () => text("找不到這台自走車，或它已經除役。請重新點「報修」選擇。"),

  /** 報修的第三步：請他用文字描述故障狀況；快速回覆「不報修了」 */
  askRepairDescription: (label: string, cancel: PostbackAction) =>
    textWithQuickReply(`報修 ${label}\n請直接回覆一則文字訊息，描述故障的狀況。`, [cancel]),
  repairDescriptionRequired: (cancel: PostbackAction) =>
    textWithQuickReply("故障描述不能空白，請用文字描述故障的狀況；不報修了的話，按下方的「不報修了」。", [cancel]),
  repairDescriptionInvalid: (reason: string, cancel: PostbackAction) =>
    textWithQuickReply(`${reason}，請重新輸入故障描述；不報修了的話，按下方的「不報修了」。`, [cancel]),
  /** 報修送出的收據：日期、廠區、自走車、故障描述 */
  repairReported: (date: string, lift: Lift, site: Site, description: string): FlexMessage =>
    flex(
      `報修已送出：${liftSerialLabel(site.name, lift.serialNumber)}`,
      card({
        title: "報修已送出",
        subtitle: "謝謝你，管理者會盡快處理",
        color: COLOR.warn,
        body: [
          field("日期", formatDateLabel(date)),
          field("廠區", site.name),
          field("自走車", lift.serialNumber),
          field("故障描述", description),
        ],
      }),
    ),
  repairFailed: (reason: string) => text(`報修失敗：${reason}`),
  repairCancelled: () => text("已取消報修。"),

  /** 可以做未充電回報的人按下「報修」：先選故障報修或未充電回報 */
  chooseRepairKind: (fault: PostbackAction, uncharged: PostbackAction) => textWithQuickReply("要回報什麼？", [fault, uncharged]),

  /** 未充電回報的第一步：快速回覆選廠區；每個有可以回報的車（有車號、沒有除役）的廠區一個按鈕 */
  unchargedPickSite: (sites: { site: Site; lifts: number }[], action: (site: Site, label: string) => PostbackAction): LineMessage =>
    choose(
      "未充電回報：沒充電的自走車在哪個廠區？",
      "未充電回報：請選擇廠區",
      sites,
      ({ site, lifts }, max) => labelWithSuffix(site.name, `（${lifts} 台）`, max),
      ({ site }, label) => action(site, label),
    ),
  noLiftsToReportUncharged: () => text("目前沒有自走車可以做未充電回報。"),
  noLiftsToReportUnchargedAtSite: () => text("這個廠區目前沒有自走車，請重新點「報修」選擇其他廠區。"),

  /** 未充電回報的第二步：一張泡泡列出這個廠區可以回報的車，各附「未充電」按鈕；維修中和已回報的標示出來 */
  unchargedPickLift(days: LiftDay[], reported: ReadonlySet<number>, action: (day: LiftDay) => PostbackAction): FlexMessage {
    const site = days[0]?.site.name ?? "";
    const rows = days.map((day) => {
      const maintenance = day.lift.status === "maintenance";
      const done = reported.has(day.lift.id);
      return listRow({
        title: listLiftLabel(day.site.name, day.lift.serialNumber),
        subtitle: truncate(day.lift.name, LIST_TEXT_MAX.name),
        status: maintenance
          ? done
            ? { label: `${LIFT_STATUS_LABEL.maintenance}・${UNCHARGED_REPORTED_LABEL}`, color: COLOR.danger, wrap: true }
            : { label: LIFT_STATUS_LABEL.maintenance, color: COLOR.danger }
          : done
            ? { label: UNCHARGED_REPORTED_LABEL, color: COLOR.warn }
            : undefined,
        action: action(day),
        actionColor: COLOR.warn,
      });
    });
    return flex(
      `未充電回報：請選擇${site}的自走車`,
      listBubble(
        [
          { type: "text", text: "未充電回報", size: "sm", weight: "bold", color: COLOR.warn },
          { type: "text", text: `${site} 哪一台沒充電？`, size: "lg", weight: "bold", color: COLOR.text, wrap: true },
        ],
        rows,
      ),
    );
  },

  /** 只有一個人可以記時，未充電回報的確認卡：車、使用日、會被記違規的使用者；只能確認或不回報了，不能改日期或使用者 */
  confirmUncharged: (target: UnchargedCard, confirm: PostbackAction, cancel: PostbackAction): FlexMessage =>
    flex(
      `確認未充電回報：${formatMonthDay(target.usageDate)} 使用的 ${liftSerialLabel(target.site.name, target.lift.serialNumber)}（${target.user.name}）`,
      card({
        title: "確認未充電回報",
        subtitle: "確認後會記一筆未充電違規給這位使用者",
        color: COLOR.warn,
        body: [
          field("自走車", liftSerialLabel(target.site.name, target.lift.serialNumber)),
          field("使用日", formatDateLabel(target.usageDate)),
          field("使用者", target.user.name),
          { type: "separator", margin: "md" },
          { type: "text", text: "人或日期不對時，請按「不回報了」，再請管理者處理。", size: "xs", color: COLOR.muted, wrap: true },
        ],
        buttons: [button(confirm, { style: "primary", color: COLOR.warn, flex: 1 }), button(cancel, { style: "secondary", flex: 1 })],
      }),
    ),
  /**
   * 今天和前一個使用日是不同人時，未充電回報的確認卡：列出兩個人的使用日和名字，按下人名就直接成立。
   * 兩個人的按鈕樣式相同，不預設任何一個；使用日已有人回報的人只列出來，沒有按鈕。
   * today 是回報日；action 用組好的按鈕文字和完整的說明（displayText）產生按鈕
   */
  chooseUnchargedUser: (
    { lift, site, candidates }: UnchargedPreview,
    today: string,
    action: (candidate: UnchargedCandidate, label: string, displayText: string) => PostbackAction,
    cancel: PostbackAction,
  ): FlexMessage => {
    const day = ({ usageDate }: UnchargedCandidate) => (usageDate === today ? `今天 ${formatMonthDay(usageDate)}` : formatMonthDay(usageDate));
    return flex(
      `未充電回報：${liftSerialLabel(site.name, lift.serialNumber)} 要記給誰？${candidates.map((c) => `${c.user.name}（${day(c)}）`).join("、")}`,
      card({
        title: "未充電回報：要記給誰？",
        subtitle: "按下人名後會直接記一筆未充電違規給這位使用者",
        color: COLOR.warn,
        size: "mega",
        body: [
          field("自走車", liftSerialLabel(site.name, lift.serialNumber)),
          ...candidates.flatMap((c): FlexComponent[] => [
            { type: "separator", margin: "md" },
            field("使用日", `${formatDateLabel(c.usageDate)}${c.usageDate === today ? "今天" : ""}`),
            field("使用者", c.user.name),
            ...(c.reported ? [field("狀態", UNCHARGED_CANDIDATE_REPORTED, COLOR.warn)] : []),
          ]),
          { type: "separator", margin: "md" },
          { type: "text", text: "人或日期都不對時，請按「不回報了」，再請管理者處理。", size: "xs", color: COLOR.muted, wrap: true },
        ],
        buttons: [
          ...candidates
            .filter((c) => !c.reported)
            .map((c) =>
              button(action(c, fullWidthButtonLabel("記給 ", c.user.name, `（${day(c)}）`), `記給 ${c.user.name}（${day(c)}）`), {
                style: "primary",
                color: COLOR.warn,
              }),
            ),
          button(cancel, { style: "secondary" }),
        ],
        stackButtons: true,
      }),
    );
  },
  /** 未充電違規成立後回覆回報的人 */
  unchargedRecorded: (target: UnchargedCard) =>
    text(`已記錄。\n${formatDateLabel(target.usageDate)}使用的 ${liftSerialLabel(target.site.name, target.lift.serialNumber)} 未充電，已記給 ${target.user.name}。`),
  /** 不能回報或沒有成立，例如「這台車今天已經有人回報未充電」「已有人回報」「資料已變動，請重新回報」 */
  unchargedFailed: (reason: string) => text(reason),
  unchargedCancelled: () => text("好的，不回報了。"),

  /**
   * 推播：當事人用過的車被回報未充電，記了一筆違規；monthCount 是使用日所在月份的違規次數。
   * 達 UNCHARGED_MONTHLY_LIMIT 次以上時加上「本月已達 3 次」。
   * 使用日不在 today 的月份時（例如 1/1 回報 12/31 的使用），寫成使用日的月份，例如「12 月第 3 次」
   */
  unchargedRecordedNotice: (usageDate: string, lift: NotifiedLift, monthCount: number, today: string): FlexMessage => {
    const month = usageDate.slice(0, 7) === today.slice(0, 7) ? "本月" : `${Number(usageDate.slice(5, 7))} 月`;
    const reached = monthCount >= UNCHARGED_MONTHLY_LIMIT ? `${month}已達 ${UNCHARGED_MONTHLY_LIMIT} 次` : null;
    return flex(
      `${formatMonthDay(usageDate)} 使用的 ${liftLabel(lift.siteName, lift.code)} 未充電，${month}第 ${monthCount} 次${reached ? `，${reached}` : ""}`,
      card({
        title: "未充電違規",
        subtitle: `${formatMonthDay(usageDate)} 使用的 ${liftLabel(lift.siteName, lift.code)} 未充電`,
        color: COLOR.danger,
        body: [
          field("使用日", formatDateLabel(usageDate)),
          field("自走車", fullLiftLabel(lift.siteName, lift.code, lift.name)),
          field(`${month}次數`, `第 ${monthCount} 次`, COLOR.danger),
          ...(reached ? [{ type: "text", text: reached, size: "sm", weight: "bold", color: COLOR.danger, wrap: true } satisfies FlexComponent] : []),
          { type: "separator", margin: "md" },
          { type: "text", text: "用完請記得充電。如有疑問請聯絡管理者。", size: "xs", color: COLOR.muted, wrap: true },
        ],
      }),
    );
  },

  /**
   * 推播：當事人的一筆未充電違規被管理者撤銷；monthCount 是撤銷後使用日所在月份的違規次數。
   * 可以撤銷過去月份的違規，所以次數標上使用日的月份，不寫「本月」
   */
  unchargedRevokedNotice: (usageDate: string, lift: NotifiedLift, reason: string, monthCount: number): FlexMessage => {
    const month = `${Number(usageDate.slice(5, 7))} 月`;
    return flex(
      `${formatMonthDay(usageDate)} 使用的 ${liftLabel(lift.siteName, lift.code)} 未充電違規已撤銷，${month}目前 ${monthCount} 次`,
      card({
        title: "未充電違規已撤銷",
        subtitle: `${formatMonthDay(usageDate)} 使用的 ${liftLabel(lift.siteName, lift.code)} 的未充電違規已撤銷`,
        color: COLOR.ok,
        body: [
          field("使用日", formatDateLabel(usageDate)),
          field("自走車", fullLiftLabel(lift.siteName, lift.code, lift.name)),
          field("撤銷原因", reason),
          field(`${month}次數`, `${monthCount} 次`),
          { type: "separator", margin: "md" },
          { type: "text", text: `這筆違規不再算進 ${month}的違規次數。`, size: "xs", color: COLOR.muted, wrap: true },
        ],
      }),
    );
  },

  /** 啟用推播；有平台網址時附「開啟平台」按鈕，讓他用 LINE 登入平台看可預約的自走車和自己的預約 */
  activated: (platformUrl: string | null): FlexMessage => {
    const body: FlexComponent[] = [
      { type: "text", text: "你現在可以預約了！", size: "md", weight: "bold", color: COLOR.text, wrap: true },
      { type: "text", text: "點下方選單的「預約自走車」開始預約。", size: "sm", color: COLOR.text, wrap: true },
    ];
    const buttons = [];
    if (platformUrl) {
      body.push({ type: "text", text: "在平台上可以查看可預約的自走車和你的預約（用 LINE 登入）。", size: "xs", color: COLOR.muted, wrap: true });
      const open: UriAction = { type: "uri", label: "開啟平台", uri: platformUrl };
      buttons.push(button(open, { style: "primary", color: COLOR.primary }));
    }
    return flex("帳號已啟用：你現在可以預約了！", card({ title: "帳號已啟用", color: COLOR.ok, body, buttons }));
  },
};
