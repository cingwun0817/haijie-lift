import { formatDateLabel } from "@/lib/taipei-time";
import { CANCEL_DEADLINE_MESSAGE } from "@/reservation/rules";
import {
  LIFT_STATUS_LABEL,
  liftLabel,
  type DateRange,
  type Lift,
  type LiftDay,
  type MyReservation,
  type Reservation,
  TRADE_LABEL,
  type Site,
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

/** LINE 的一組卡片（carousel）最多 12 張；一次回覆最多 5 則訊息；按鈕文字最多 40 個字 */
const CAROUSEL_MAX = 12;
const REPLY_MAX = 5;
const BUTTON_LABEL_MAX = 40;

function truncate(label: string, max: number): string {
  const chars = [...label];
  return chars.length <= max ? label : `${chars.slice(0, max - 1).join("")}…`;
}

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

/** 只有一個按鈕的小卡片 */
function cancelOnly(prompt: string, action: PostbackAction): FlexMessage {
  return {
    type: "flex",
    altText: prompt,
    contents: {
      type: "bubble",
      size: "kilo",
      body: { type: "box", layout: "vertical", contents: [{ type: "text", text: prompt, size: "sm", color: COLOR.muted, wrap: true }] },
      footer: { type: "box", layout: "vertical", contents: [{ type: "button", style: "secondary", height: "sm", action }] },
    },
  };
}

const ASK_PHONE = `請回覆你的手機或電話號碼，例如 ${PHONE_EXAMPLE}。`;

function myReservationCard(item: MyReservation, cancel: (item: MyReservation) => PostbackAction): FlexBubble {
  const { reservation, lift, site, cancellable } = item;
  const body: FlexComponent[] = [
    { type: "text", text: formatDateLabel(reservation.date), weight: "bold", size: "md", color: COLOR.primary },
    // 廠區是預約當時的廠區
    { type: "text", text: liftLabel(site.name, lift.code), weight: "bold", size: "xl", color: COLOR.text, wrap: true },
    { type: "text", text: lift.name, size: "sm", color: COLOR.muted, wrap: true },
  ];
  if (reservation.note) {
    body.push({ type: "text", text: `備註：${reservation.note}`, size: "sm", color: COLOR.text, wrap: true });
  }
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
              { type: "button", style: "secondary", color: COLOR.danger, height: "sm", action: cancel(item) },
            ],
          },
        }
      : {}),
  };
}

/** 有待處理報修的車，車況卡片上的標示；仍然可以預約 */
const REPAIR_REPORTED_LABEL = "已有人報修";

function liftCard(
  date: string,
  day: LiftDay,
  viewerId: number,
  book: (day: LiftDay) => PostbackAction,
  reported: boolean,
): FlexBubble {
  const { lift, site, state, reservation } = day;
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
    { type: "text", text: liftLabel(site.name, lift.code), weight: "bold", size: "xl", color: COLOR.text, wrap: true },
    { type: "text", text: lift.name, size: "sm", color: COLOR.muted, wrap: true },
    { type: "separator", margin: "md" },
    { type: "text", text: status.label, size: "md", weight: "bold", color: status.color, wrap: true },
  ];
  if (reported) body.push({ type: "text", text: REPAIR_REPORTED_LABEL, size: "sm", color: COLOR.warn, wrap: true });
  return {
    type: "bubble",
    size: "kilo",
    body: { type: "box", layout: "vertical", spacing: "sm", contents: body },
    ...(state === "available"
      ? {
          footer: {
            type: "box",
            layout: "vertical",
            contents: [{ type: "button", style: "primary", color: COLOR.primary, height: "sm", action: book(day) }],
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
  useMenu: () => text("請使用下方選單操作：「預約自走車」、「我的預約」或「報修」；「開啟平台」可以查看車況。"),
  comingSoon: () => text("這個功能即將開放，敬請期待。"),

  /** 點「預約自走車」：請他用日期選擇器挑一天 */
  pickDate: (range: DateRange, data: string) =>
    datePicker(range, data, `請選擇要使用的日期。\n可以選 ${formatDateLabel(range.from)} 到 ${formatDateLabel(range.to)}`),
  dateOutOfRange: (reason: string, range: DateRange, data: string): LineMessage[] => [
    text(`${reason}，請重新選擇。`),
    datePicker(range, data, `可以選 ${formatDateLabel(range.from)} 到 ${formatDateLabel(range.to)}`),
  ],
  noLifts: () => text("目前沒有自走車可以預約，如有需要請聯絡管理者。"),
  noLiftsAtSite: () => text("這個廠區目前沒有自走車可以預約，請重新點「預約自走車」選擇其他廠區。"),

  /** 選好日期後：每個有自走車的廠區一個按鈕，附上那天可預約的台數 */
  pickSite(
    date: string,
    sites: { site: Site; free: number }[],
    action: (site: Site, label: string) => PostbackAction,
  ): FlexMessage {
    return {
      type: "flex",
      altText: `${formatDateLabel(date)}：請選擇廠區`,
      contents: {
        type: "bubble",
        size: "kilo",
        body: {
          type: "box",
          layout: "vertical",
          spacing: "sm",
          contents: [
            { type: "text", text: formatDateLabel(date), size: "xs", color: COLOR.muted },
            { type: "text", text: "選擇廠區", weight: "bold", size: "lg", color: COLOR.text },
            { type: "text", text: "請選擇要使用哪個廠區的自走車。", size: "sm", color: COLOR.muted, wrap: true },
          ],
        },
        footer: {
          type: "box",
          layout: "vertical",
          spacing: "sm",
          contents: sites.map(({ site, free }) => {
            const suffix = free > 0 ? `（${free} 台可預約）` : "（已無空車）";
            const label = truncate(site.name, BUTTON_LABEL_MAX - suffix.length) + suffix;
            // 已無空車的廠區仍然可以點進去看車況（誰預約了、哪台維修中）
            return free > 0
              ? { type: "button", style: "primary", color: COLOR.primary, height: "sm", action: action(site, label) }
              : { type: "button", style: "secondary", height: "sm", action: action(site, label) };
          }),
        },
      },
    };
  },

  /**
   * 某一天某個廠區的車況卡片：每台未除役的自走車一張，空車附「預約」按鈕。
   * openRepairs 是每台車的待處理報修件數；有報修的車標示「已有人報修」，但仍然可以預約。
   */
  dayCards(
    date: string,
    days: LiftDay[],
    viewerId: number,
    book: (day: LiftDay) => PostbackAction,
    openRepairs: Record<number, number> = {},
  ): LineMessage[] {
    const free = days.filter((d) => d.state === "available").length;
    const site = days[0]?.site.name ?? "";
    return carousels(
      `${formatDateLabel(date)}${site}的自走車車況：${free} 台可預約`,
      days.map((d) => liftCard(date, d, viewerId, book, (openRepairs[d.lift.id] ?? 0) > 0)),
    );
  },

  /** 按下「預約」後：問要不要加備註，附「不用備註，直接預約」按鈕 */
  askReservationNote: (date: string, label: string, skip: PostbackAction): FlexMessage => ({
    type: "flex",
    altText: `預約 ${label}：要加備註嗎？`,
    contents: {
      type: "bubble",
      size: "kilo",
      body: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          { type: "text", text: formatDateLabel(date), size: "xs", color: COLOR.muted },
          { type: "text", text: `預約 ${label}`, weight: "bold", size: "lg", color: COLOR.text, wrap: true },
          { type: "text", text: "要加備註嗎？", weight: "bold", size: "md", color: COLOR.primary },
          {
            type: "text",
            text: "要加的話，直接回覆一則文字訊息；不用的話，按下方按鈕就會完成預約。",
            size: "sm",
            color: COLOR.muted,
            wrap: true,
          },
        ],
      },
      footer: {
        type: "box",
        layout: "vertical",
        contents: [{ type: "button", style: "primary", color: COLOR.primary, height: "sm", action: skip }],
      },
    },
  }),
  reservationNoteRequired: (skip: PostbackAction): LineMessage[] => [
    text("請用文字回覆備註。"),
    cancelOnly("不用備註的話，可以按下方按鈕", skip),
  ],
  reservationNoteInvalid: (reason: string, skip: PostbackAction): LineMessage[] => [
    text(`${reason}，請重新輸入備註。`),
    cancelOnly("不用備註的話，可以按下方按鈕", skip),
  ],
  reserved: (date: string, lift: Lift, site: Site, note = "") =>
    text(
      `預約成功！\n日期：${formatDateLabel(date)}\n自走車：${liftLabel(site.name, lift.code)}（${lift.name}）` +
        (note ? `\n備註：${note}` : ""),
    ),
  reserveFailed: (reason: string) => text(`預約失敗：${reason}`),

  noReservations: () => text("你目前沒有預約。\n點下方選單的「預約自走車」開始預約。"),
  /** 我的預約：每筆一張卡片；期限前的附「取消」按鈕 */
  myReservations: (items: MyReservation[], cancel: (item: MyReservation) => PostbackAction): LineMessage[] =>
    carousels(`我的預約：共 ${items.length} 筆`, items.map((item) => myReservationCard(item, cancel))),
  cancelled: (reservation: Reservation, lift: Lift, site: Site) =>
    text(
      `已取消預約。\n日期：${formatDateLabel(reservation.date)}\n自走車：${liftLabel(site.name, lift.code)}（${lift.name}）`,
    ),
  cancelFailed: (reason: string) => text(`取消失敗：${reason}`),
  /** 推播：預約的自走車被設成維修中或已除役，這些日期的預約已被取消 */
  cancelledByLift: (
    lift: Pick<Lift, "code" | "name"> & { siteName: string },
    status: "maintenance" | "retired",
    dates: string[],
  ) =>
    text(
      `你預約的自走車 ${liftLabel(lift.siteName, lift.code)}（${lift.name}）${status === "maintenance" ? "進廠維修" : "已除役"}，` +
        `以下預約已被取消：\n${dates.map((d) => `・${formatDateLabel(d)}`).join("\n")}\n` +
        "請點下方選單的「預約自走車」改訂別台，如有需要請聯絡管理者。",
    ),
  /** 管理者取消了他的預約 */
  cancelledByManager: (date: string, lift: Pick<Lift, "code" | "name"> & { siteName: string }) =>
    text(
      `管理者已取消你 ${formatDateLabel(date)}預約的自走車 ${liftLabel(lift.siteName, lift.code)}（${lift.name}）。\n` +
        "如有疑問請聯絡管理者。",
    ),
  /** 管理者把他的預約改派到同一天的另一台車；寫出新的車號 */
  reassigned: (
    date: string,
    from: Pick<Lift, "code" | "name"> & { siteName: string },
    to: Pick<Lift, "code" | "name"> & { siteName: string },
  ) =>
    text(
      `管理者已改派你 ${formatDateLabel(date)}的預約：\n` +
        `${liftLabel(from.siteName, from.code)} → ${liftLabel(to.siteName, to.code)}（${to.name}）\n` +
        "當天請使用新的自走車，如有疑問請聯絡管理者。",
    ),
  /** 報修的第一步：選廠區；每個有未除役自走車的廠區一個按鈕 */
  repairPickSite(sites: { site: Site; lifts: number }[], action: (site: Site, label: string) => PostbackAction): FlexMessage {
    return {
      type: "flex",
      altText: "報修：請選擇廠區",
      contents: {
        type: "bubble",
        size: "kilo",
        body: {
          type: "box",
          layout: "vertical",
          spacing: "sm",
          contents: [
            { type: "text", text: "報修", weight: "bold", size: "lg", color: COLOR.text },
            { type: "text", text: "故障的自走車在哪個廠區？", size: "sm", color: COLOR.muted, wrap: true },
          ],
        },
        footer: {
          type: "box",
          layout: "vertical",
          spacing: "sm",
          contents: sites.map(({ site, lifts }) => {
            const suffix = `（${lifts} 台）`;
            const label = truncate(site.name, BUTTON_LABEL_MAX - suffix.length) + suffix;
            return { type: "button", style: "secondary", height: "sm", action: action(site, label) };
          }),
        },
      },
    };
  },
  noLiftsToRepair: () => text("目前沒有自走車可以報修。"),
  noLiftsToRepairAtSite: () => text("這個廠區目前沒有自走車，請重新點「報修」選擇其他廠區。"),

  /** 報修的第二步：選車；每台未除役的自走車一張卡片，已有待處理報修的標示出來 */
  repairPickLift(days: LiftDay[], openRepairs: Record<number, number>, action: (day: LiftDay) => PostbackAction): LineMessage[] {
    const site = days[0]?.site.name ?? "";
    return carousels(
      `報修：請選擇${site}的自走車`,
      days.map((day): FlexBubble => {
        const body: FlexComponent[] = [
          { type: "text", text: liftLabel(day.site.name, day.lift.code), weight: "bold", size: "xl", color: COLOR.text, wrap: true },
          { type: "text", text: day.lift.name, size: "sm", color: COLOR.muted, wrap: true },
        ];
        const notes: FlexComponent[] = [];
        if (day.lift.status === "maintenance") {
          notes.push({ type: "text", text: LIFT_STATUS_LABEL.maintenance, size: "sm", weight: "bold", color: COLOR.warn });
        }
        if ((openRepairs[day.lift.id] ?? 0) > 0) {
          notes.push({ type: "text", text: REPAIR_REPORTED_LABEL, size: "sm", color: COLOR.warn, wrap: true });
        }
        if (notes.length > 0) body.push({ type: "separator", margin: "md" }, ...notes);
        return {
          type: "bubble",
          size: "kilo",
          body: { type: "box", layout: "vertical", spacing: "sm", contents: body },
          footer: {
            type: "box",
            layout: "vertical",
            contents: [{ type: "button", style: "primary", color: COLOR.danger, height: "sm", action: action(day) }],
          },
        };
      }),
    );
  },
  repairLiftGone: () => text("找不到這台自走車，或它已經除役。請重新點「報修」選擇。"),

  /** 報修的第三步：請他用文字描述故障狀況；附「不報修了」按鈕 */
  askRepairDescription: (label: string, cancel: PostbackAction): FlexMessage => ({
    type: "flex",
    altText: `報修 ${label}：請輸入故障描述`,
    contents: {
      type: "bubble",
      size: "kilo",
      body: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          { type: "text", text: `報修 ${label}`, weight: "bold", size: "lg", color: COLOR.text, wrap: true },
          { type: "text", text: "請直接回覆一則文字訊息，描述故障的狀況。", size: "sm", color: COLOR.muted, wrap: true },
        ],
      },
      footer: {
        type: "box",
        layout: "vertical",
        contents: [{ type: "button", style: "secondary", height: "sm", action: cancel }],
      },
    },
  }),
  repairDescriptionRequired: (cancel: PostbackAction): LineMessage[] => [
    text("故障描述不能空白，請用文字描述故障的狀況。"),
    cancelOnly("不報修了，可以按下方按鈕", cancel),
  ],
  repairDescriptionInvalid: (reason: string, cancel: PostbackAction): LineMessage[] => [
    text(`${reason}，請重新輸入故障描述。`),
    cancelOnly("不報修了，可以按下方按鈕", cancel),
  ],
  repairReported: (lift: Lift, site: Site, description: string) =>
    text(
      `已收到報修，謝謝你！\n自走車：${liftLabel(site.name, lift.code)}（${lift.name}）\n故障描述：${description}\n管理者會盡快處理。`,
    ),
  repairFailed: (reason: string) => text(`報修失敗：${reason}`),
  repairCancelled: () => text("已取消報修。"),

  /** 啟用推播；有平台網址時附上連結，讓他用 LINE 登入平台看車況和自己的預約 */
  activated: (platformUrl: string | null) =>
    text(
      "你現在可以預約了！\n點下方選單的「預約自走車」開始預約。" +
        (platformUrl ? `\n\n在平台上可以查看車況和你的預約（用 LINE 登入）：\n${platformUrl}` : ""),
    ),
};
