import { formatDateLabel } from "@/lib/taipei-time";
import { checkUserReservableDate, reservationWindow, type ReservationRules } from "@/reservation/rules";
import type { Notification, User } from "@/reservation/types";
import type { LineClient, LineMessage, PostbackAction } from "./client";
import type { MessageEvent, PostbackEvent, WebhookBody, WebhookEvent } from "./events";
import { replies } from "./replies";
import { verifySignature } from "./signature";

export type LineAdapterDeps = {
  rules: ReservationRules;
  client: LineClient;
  channelSecret: string;
  /** 現在時間；預約規則模組不讀系統時鐘，由這裡傳入 */
  now: () => Date;
};

/** 圖文選單的 postback data（action=reserve、action=my-reservations） */
export const MENU_ACTIONS = { reserve: "reserve", myReservations: "my-reservations" } as const;

export type MenuAction = (typeof MENU_ACTIONS)[keyof typeof MENU_ACTIONS];

export function menuPostbackData(action: MenuAction): string {
  return new URLSearchParams({ action }).toString();
}

/** 車況卡片上「預約」按鈕、我的預約卡片上「取消」按鈕的 postback data */
const BOOK_ACTION = "book";
const CANCEL_ACTION = "cancel";

function cancelAction(reservationId: number, liftCode: string, date: string): PostbackAction {
  return {
    type: "postback",
    label: "取消",
    data: new URLSearchParams({ action: CANCEL_ACTION, reservation: String(reservationId) }).toString(),
    displayText: `取消 ${liftCode} · ${formatDateLabel(date)}`,
  };
}

/** postback data 裡的正整數 id；不正確時回傳 null */
function idParam(params: URLSearchParams, name: string): number | null {
  const id = Number(params.get(name));
  return Number.isInteger(id) && id > 0 ? id : null;
}

function bookAction(liftId: number, liftCode: string, date: string): PostbackAction {
  return {
    type: "postback",
    label: "預約",
    data: new URLSearchParams({ action: BOOK_ACTION, lift: String(liftId), date }).toString(),
    displayText: `預約 ${liftCode} · ${formatDateLabel(date)}`,
  };
}

function notificationMessages(notification: Notification): LineMessage[] {
  switch (notification.kind) {
    case "user.activated":
      return [replies.activated()];
    case "reservation.cancelled_by_lift":
      return [replies.cancelledByLift(notification.lift, notification.liftStatus, notification.dates)];
  }
}

/**
 * LINE 轉接層：驗證 webhook 簽章，把 LINE 事件轉成預約規則模組的指令或查詢，
 * 再把結果轉成回覆訊息；也負責把規則模組產生的通知轉成推播。
 * 使用者自己的操作一律用回覆訊息，只有通知才用推播。
 */
export function createLineAdapter({ rules, client, channelSecret, now }: LineAdapterDeps) {
  function onFollow(user: User | null): LineMessage[] {
    // 封鎖後重新加好友：依 LINE user ID 接回原本的資料
    if (!user) return [replies.askName()];
    if (user.status === "active") return [replies.welcomeBackActive(user)];
    if (user.status === "disabled") return [replies.welcomeBackDisabled(user)];
    return [replies.welcomeBackPending(user)];
  }

  async function onMessage(event: MessageEvent, lineUserId: string, user: User | null): Promise<LineMessage[]> {
    if (user) {
      if (user.status === "pending") return [replies.stillPending(user)];
      if (user.status === "disabled") return [replies.disabled()];
      return [replies.useMenu()];
    }
    // 已經有 LINE user ID 但還沒有名字：這則文字訊息就是名字
    if (event.message.type !== "text" || !("text" in event.message) || !event.message.text.trim()) {
      return [replies.askNameAgain()];
    }
    const result = await rules.commands.registerUser({ now: now() }, { lineUserId, name: event.message.text });
    if (result.ok) return [replies.registered(result.value)];
    if (result.error.code === "line_user_taken") {
      // 同時收到兩則訊息時，另一則已經建立了使用者
      const existing = await rules.queries.findUserByLineUserId(lineUserId);
      return existing ? [replies.stillPending(existing)] : [replies.askNameAgain()];
    }
    return [replies.invalidName(result.error.message)];
  }

  /**
   * 「預約自走車」：圖文選單是固定的，無法每天更新日期選擇器的範圍，
   * 所以先回覆一個範圍在當下算好的日期選擇器；選好日期後（params.date）再回覆車況卡片。
   */
  async function onReserve(user: User, date: string | undefined): Promise<LineMessage[]> {
    const at = now();
    const range = reservationWindow(at);
    const pickerData = menuPostbackData(MENU_ACTIONS.reserve);
    if (!date) return [replies.pickDate(range, pickerData)];
    // 例如隔天才按舊的日期選擇器：說明原因，再給一個新的
    const badDate = checkUserReservableDate(at, date);
    if (badDate) return replies.dateOutOfRange(badDate.message, range, pickerData);
    const days = await rules.queries.dayStatus(date);
    if (days.length === 0) return [replies.noLifts()];
    return replies.dayCards(date, days, user.id, (lift) => bookAction(lift.id, lift.code, date));
  }

  /** 以這位使用者為操作者、現在時間的指令情境 */
  function asUser(user: User) {
    return { actor: { type: "user" as const, userId: user.id }, channel: "chat" as const, now: now() };
  }

  async function onBook(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const liftId = idParam(params, "lift");
    const date = params.get("date") ?? "";
    if (liftId === null) return [replies.reserveFailed("找不到這台自走車")];
    const result = await rules.commands.reserve(asUser(user), { liftId, date });
    if (!result.ok) return [replies.reserveFailed(result.error.message)];
    const lift = await rules.queries.findLift(liftId);
    return lift ? [replies.reserved(date, lift)] : [];
  }

  async function onMyReservations(user: User): Promise<LineMessage[]> {
    const items = await rules.queries.myReservations(user.id, now());
    if (items.length === 0) return [replies.noReservations()];
    return replies.myReservations(items, (r, lift) => cancelAction(r.id, lift.code, r.date));
  }

  async function onCancel(user: User, params: URLSearchParams): Promise<LineMessage[]> {
    const reservationId = idParam(params, "reservation");
    if (reservationId === null) return [replies.cancelFailed("找不到這筆預約")];
    const result = await rules.commands.cancelReservation(asUser(user), reservationId);
    if (!result.ok) return [replies.cancelFailed(result.error.message)];
    const lift = await rules.queries.findLift(result.value.liftId);
    return lift ? [replies.cancelled(result.value, lift)] : [];
  }

  async function onPostback(event: PostbackEvent, user: User | null): Promise<LineMessage[]> {
    if (!user) return [replies.askName()];
    // 待啟用的使用者點選單任何功能，都回覆「尚未啟用」
    if (user.status === "pending") return [replies.notActivated()];
    if (user.status === "disabled") return [replies.disabled()];
    const params = new URLSearchParams(event.postback.data);
    switch (params.get("action")) {
      case MENU_ACTIONS.reserve:
        return onReserve(user, event.postback.params?.date);
      case BOOK_ACTION:
        return onBook(user, params);
      case MENU_ACTIONS.myReservations:
        return onMyReservations(user);
      case CANCEL_ACTION:
        return onCancel(user, params);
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
        return onFollow(user);
      case "message":
        return onMessage(event, lineUserId, user);
      case "postback":
        return onPostback(event, user);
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
          await client.push(user.lineUserId, notificationMessages(notification));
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
