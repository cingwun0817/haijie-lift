import { formatDateLabel } from "@/lib/taipei-time";
import { CANCEL_DEADLINE_MESSAGE } from "@/reservation/rules";
import {
  LIFT_STATUS_LABEL,
  type DateRange,
  type Lift,
  type LiftDay,
  type MyReservation,
  type Reservation,
  TRADE_LABEL,
  type User,
} from "@/reservation/types";
import { PHONE_EXAMPLE } from "@/reservation/phone";
import type { FlexBubble, FlexComponent, FlexMessage, LineMessage, PostbackAction } from "./client";

// 官方帳號回覆和推播的文字。集中在這裡，方便之後統一調整語氣。

const text = (t: string): LineMessage => ({ type: "text", text: t });

const COLOR = {
  primary: "#2563eb",
  text: "#0f172a",
  muted: "#64748b",
  ok: "#16a34a",
  taken: "#64748b",
  warn: "#d97706",
  danger: "#dc2626",
};

/** LINE 的一組卡片（carousel）最多 12 張；一次回覆最多 5 則訊息 */
const CAROUSEL_MAX = 12;
const REPLY_MAX = 5;

function datePicker(range: DateRange, data: string, prompt: string): FlexMessage {
  return {
    type: "flex",
    altText: "預約自走車：請選擇日期",
    contents: {
      type: "bubble",
      size: "kilo",
      body: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          { type: "text", text: "預約自走車", weight: "bold", size: "lg", color: COLOR.text },
          { type: "text", text: prompt, size: "sm", color: COLOR.muted, wrap: true },
        ],
      },
      footer: {
        type: "box",
        layout: "vertical",
        contents: [
          {
            type: "button",
            style: "primary",
            color: COLOR.primary,
            action: { type: "datetimepicker", label: "選擇日期", data, mode: "date", initial: range.from, min: range.from, max: range.to },
          },
        ],
      },
    },
  };
}

/** 把卡片分成幾組 carousel；超過一次回覆的上限時，只回覆前面的 */
function carousels(altText: string, bubbles: FlexBubble[]): LineMessage[] {
  const messages: LineMessage[] = [];
  for (let i = 0; i < bubbles.length && messages.length < REPLY_MAX; i += CAROUSEL_MAX) {
    messages.push({ type: "flex", altText, contents: { type: "carousel", contents: bubbles.slice(i, i + CAROUSEL_MAX) } });
  }
  return messages;
}

/** 選工種：每個工種一個按鈕 */
function tradePicker(actions: PostbackAction[]): FlexMessage {
  return {
    type: "flex",
    altText: "請選擇你的工種",
    contents: {
      type: "bubble",
      size: "kilo",
      body: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          { type: "text", text: "請選擇你的工種", weight: "bold", size: "lg", color: COLOR.text },
          { type: "text", text: "按下符合你工作的類別", size: "sm", color: COLOR.muted, wrap: true },
        ],
      },
      footer: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: actions.map((action) => ({ type: "button", style: "secondary", color: COLOR.primary, height: "sm", action })),
      },
    },
  };
}

const ASK_PHONE = `請回覆你的手機或電話號碼，例如 ${PHONE_EXAMPLE}。`;

function myReservationCard(item: MyReservation, cancel: (r: Reservation, lift: Lift) => PostbackAction): FlexBubble {
  const { reservation, lift, cancellable } = item;
  const body: FlexComponent[] = [
    { type: "text", text: formatDateLabel(reservation.date), weight: "bold", size: "md", color: COLOR.primary },
    { type: "text", text: lift.code, weight: "bold", size: "xl", color: COLOR.text, wrap: true },
    { type: "text", text: lift.name, size: "sm", color: COLOR.muted, wrap: true },
  ];
  if (!cancellable) {
    body.push(
      { type: "separator", margin: "md" },
      { type: "text", text: CANCEL_DEADLINE_MESSAGE, size: "xs", color: COLOR.muted, wrap: true },
    );
  }
  return {
    type: "bubble",
    size: "kilo",
    body: { type: "box", layout: "vertical", spacing: "sm", contents: body },
    ...(cancellable
      ? {
          footer: {
            type: "box",
            layout: "vertical",
            contents: [
              { type: "button", style: "secondary", color: COLOR.danger, height: "sm", action: cancel(reservation, lift) },
            ],
          },
        }
      : {}),
  };
}

function liftCard(date: string, day: LiftDay, viewerId: number, book: (lift: Lift) => PostbackAction): FlexBubble {
  const { lift, state, reservation } = day;
  const status =
    state === "maintenance"
      ? { label: LIFT_STATUS_LABEL.maintenance, color: COLOR.warn }
      : reservation && reservation.userId === viewerId
        ? { label: "你已預約這台", color: COLOR.primary }
        : reservation
          ? { label: `已被 ${reservation.userName} 預約`, color: COLOR.taken }
          : { label: LIFT_STATUS_LABEL.available, color: COLOR.ok };
  const body: FlexComponent[] = [
    // 往回捲動對話時，也看得出是哪一天的車況
    { type: "text", text: formatDateLabel(date), size: "xs", color: COLOR.muted },
    { type: "text", text: lift.code, weight: "bold", size: "xl", color: COLOR.text, wrap: true },
    { type: "text", text: lift.name, size: "sm", color: COLOR.muted, wrap: true },
    { type: "separator", margin: "md" },
    { type: "text", text: status.label, size: "md", weight: "bold", color: status.color, wrap: true },
  ];
  return {
    type: "bubble",
    size: "kilo",
    body: { type: "box", layout: "vertical", spacing: "sm", contents: body },
    ...(state === "available"
      ? {
          footer: {
            type: "box",
            layout: "vertical",
            contents: [{ type: "button", style: "primary", color: COLOR.primary, height: "sm", action: book(lift) }],
          },
        }
      : {}),
  };
}

export const replies = {
  askName: () => text("歡迎加入自走車預約！\n請回覆你的名字，讓管理者知道你是誰。"),
  askNameAgain: () => text("請回覆你的名字（傳一則文字訊息），讓管理者知道你是誰。"),
  invalidName: (reason: string) => text(`${reason}，請重新回覆你的名字。`),
  /** 首次加入的第二步 */
  askPhone: (name: string) => text(`謝謝你，${name}！\n${ASK_PHONE}`),
  invalidPhone: (reason: string) => text(`${reason}。\n${ASK_PHONE}`),
  /** 首次加入的第三步，也用於補填工種 */
  askTrade: (actions: PostbackAction[]) => tradePicker(actions),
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
  useMenu: () => text("請使用下方選單操作：「預約自走車」或「我的預約」。"),
  comingSoon: () => text("這個功能即將開放，敬請期待。"),

  /** 點「預約自走車」：請他用日期選擇器挑一天 */
  pickDate: (range: DateRange, data: string) =>
    datePicker(range, data, `請選擇要使用的日期。\n可以選 ${formatDateLabel(range.from)} 到 ${formatDateLabel(range.to)}`),
  dateOutOfRange: (reason: string, range: DateRange, data: string): LineMessage[] => [
    text(`${reason}，請重新選擇。`),
    datePicker(range, data, `可以選 ${formatDateLabel(range.from)} 到 ${formatDateLabel(range.to)}`),
  ],
  noLifts: () => text("目前沒有自走車可以預約，如有需要請聯絡管理者。"),

  /** 某一天的車況卡片：每台未除役的自走車一張，空車附「預約」按鈕 */
  dayCards(date: string, days: LiftDay[], viewerId: number, book: (lift: Lift) => PostbackAction): LineMessage[] {
    const free = days.filter((d) => d.state === "available").length;
    return carousels(
      `${formatDateLabel(date)}的自走車車況：${free} 台可預約`,
      days.map((d) => liftCard(date, d, viewerId, book)),
    );
  },

  reserved: (date: string, lift: Lift) =>
    text(`預約成功！\n日期：${formatDateLabel(date)}\n自走車：${lift.code}（${lift.name}）`),
  reserveFailed: (reason: string) => text(`預約失敗：${reason}`),

  noReservations: () => text("你目前沒有預約。\n點下方選單的「預約自走車」開始預約。"),
  /** 我的預約：每筆一張卡片；期限前的附「取消」按鈕 */
  myReservations: (items: MyReservation[], cancel: (r: Reservation, lift: Lift) => PostbackAction): LineMessage[] =>
    carousels(`我的預約：共 ${items.length} 筆`, items.map((item) => myReservationCard(item, cancel))),
  cancelled: (reservation: Reservation, lift: Lift) =>
    text(`已取消預約。\n日期：${formatDateLabel(reservation.date)}\n自走車：${lift.code}（${lift.name}）`),
  cancelFailed: (reason: string) => text(`取消失敗：${reason}`),
  /** 推播：預約的自走車被設成維修中或已除役，這些日期的預約已被取消 */
  cancelledByLift: (lift: Pick<Lift, "code" | "name">, status: "maintenance" | "retired", dates: string[]) =>
    text(
      `你預約的自走車 ${lift.code}（${lift.name}）${status === "maintenance" ? "進廠維修" : "已除役"}，` +
        `以下預約已被取消：\n${dates.map((d) => `・${formatDateLabel(d)}`).join("\n")}\n` +
        "請點下方選單的「預約自走車」改訂別台，如有需要請聯絡管理者。",
    ),
  activated: () => text("你現在可以預約了！\n點下方選單的「預約自走車」開始預約。"),
};
