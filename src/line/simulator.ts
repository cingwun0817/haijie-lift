import { randomBytes } from "node:crypto";
import { MENU_ACTIONS, menuPostbackData, type LineAdapter, type MenuAction } from "./adapter";
import type { LineMessage, RecordingLineClient } from "./client";
import type { WebhookEvent } from "./events";

export type SimulatedIdentity = { lineUserId: string; label: string };

const MENU_LABELS: Record<MenuAction, string> = {
  [MENU_ACTIONS.reserve]: "預約自走車",
  [MENU_ACTIONS.myReservations]: "我的預約",
  [MENU_ACTIONS.repair]: "報修",
};

export type TranscriptEntry = {
  id: string;
  from: "user" | "bot";
  kind: "follow" | "unfollow" | "text" | "postback" | "reply" | "push";
  /** 文字訊息的內容；Flex 訊息是它的替代文字 */
  text: string;
  /** 系統送出的訊息原文，畫面依此畫出卡片和按鈕 */
  message?: LineMessage;
  /** 只有使用者送出的內容有時間；系統訊息緊接在觸發它的動作之後 */
  at?: string;
};

type UserAction = {
  lineUserId: string;
  kind: "follow" | "unfollow" | "text" | "postback";
  text: string;
  at: Date;
  /** 送出時 client.sent 的長度：之後的系統訊息排在這個動作後面 */
  sentIndex: number;
};

/**
 * 開發模式的 LINE 模擬器：產生模擬的 webhook 事件，透過同一個 LINE 轉接層處理，
 * 再從記錄用的假客戶端整理出每位模擬使用者的對話。
 */
export function createLineSimulator({
  adapter,
  client,
  now,
}: {
  adapter: Pick<LineAdapter, "handleEvent">;
  client: RecordingLineClient;
  now: () => Date;
}) {
  const identities: SimulatedIdentity[] = [];
  const actions: UserAction[] = [];
  const replyTokenOwner = new Map<string, string>();
  let seq = 0;

  function eventBase(lineUserId: string) {
    const id = `dev-${++seq}`;
    return {
      source: { type: "user" as const, userId: lineUserId },
      timestamp: now().getTime(),
      mode: "active" as const,
      webhookEventId: id,
      deliveryContext: { isRedelivery: false },
      replyToken: id,
    };
  }

  async function dispatch(lineUserId: string, kind: UserAction["kind"], text: string, event: WebhookEvent) {
    actions.push({ lineUserId, kind, text, at: now(), sentIndex: client.sent.length });
    if ("replyToken" in event) replyTokenOwner.set(event.replyToken, lineUserId);
    await adapter.handleEvent(event);
  }

  return {
    addIdentity(label: string): SimulatedIdentity {
      const identity = { lineUserId: `U${randomBytes(16).toString("hex")}`, label: label.trim() || "模擬使用者" };
      identities.push(identity);
      return { ...identity };
    },

    identities(): SimulatedIdentity[] {
      return identities.map((i) => ({ ...i }));
    },

    follow: (lineUserId: string) =>
      dispatch(lineUserId, "follow", "加入好友", { type: "follow", ...eventBase(lineUserId) }),

    unfollow(lineUserId: string) {
      const { replyToken: _, ...base } = eventBase(lineUserId);
      return dispatch(lineUserId, "unfollow", "封鎖", { type: "unfollow", ...base });
    },

    sendText: (lineUserId: string, text: string) => {
      const base = eventBase(lineUserId);
      return dispatch(lineUserId, "text", text, {
        type: "message",
        ...base,
        message: { type: "text", id: base.webhookEventId, text },
      });
    },

    /** 點圖文選單 */
    tapMenu: (lineUserId: string, action: MenuAction) =>
      dispatch(lineUserId, "postback", MENU_LABELS[action], {
        type: "postback",
        ...eventBase(lineUserId),
        postback: { data: menuPostbackData(action) },
      }),

    /**
     * 按下回覆訊息裡的按鈕；date 是日期選擇器選好的日期（YYYY-MM-DD）。
     * label 是顯示在對話中的文字（LINE 的 displayText）。
     */
    postback: (lineUserId: string, { data, date, label }: { data: string; date?: string; label: string }) =>
      dispatch(lineUserId, "postback", label, {
        type: "postback",
        ...eventBase(lineUserId),
        postback: { data, ...(date ? { params: { date } } : {}) },
      }),

    /** 某位模擬使用者的對話：自己送出的內容、系統的回覆和推播，依時間順序 */
    transcript(lineUserId: string): TranscriptEntry[] {
      const mine = actions.filter((a) => a.lineUserId === lineUserId);
      const entries: TranscriptEntry[] = [];
      let next = 0;
      client.sent.forEach((sent, index) => {
        while (next < mine.length && mine[next].sentIndex <= index) {
          const a = mine[next++];
          entries.push({ id: `u${actions.indexOf(a)}`, from: "user", kind: a.kind, text: a.text, at: a.at.toISOString() });
        }
        const owner = sent.kind === "reply" ? replyTokenOwner.get(sent.replyToken) : sent.to;
        if (owner !== lineUserId) return;
        sent.messages.forEach((m, i) =>
          entries.push({
            id: `b${index}-${i}`,
            from: "bot",
            kind: sent.kind,
            text: m.type === "text" ? m.text : m.altText,
            message: m,
          }),
        );
      });
      for (const a of mine.slice(next)) {
        entries.push({ id: `u${actions.indexOf(a)}`, from: "user", kind: a.kind, text: a.text, at: a.at.toISOString() });
      }
      return entries;
    },
  };
}

export type LineSimulator = ReturnType<typeof createLineSimulator>;
