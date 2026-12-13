/** 送給 LINE 的訊息（只列出這個系統用到的種類）。 */
export type LineMessage = { type: "text"; text: string };

/**
 * 可以替換的 LINE 客戶端：回覆用 reply token 回應使用者自己的操作（不計費），
 * 推播只用在預約規則模組產生的通知。
 */
export interface LineClient {
  reply(replyToken: string, messages: LineMessage[]): Promise<void>;
  push(lineUserId: string, messages: LineMessage[]): Promise<void>;
}

export type SentMessage =
  | { kind: "reply"; replyToken: string; messages: LineMessage[] }
  | { kind: "push"; to: string; messages: LineMessage[] };

export type RecordingLineClient = LineClient & {
  /** 依送出順序記錄的訊息 */
  readonly sent: SentMessage[];
};

/** 記錄訊息用的假客戶端：開發模式和測試都用它，不會真的送到 LINE。 */
export function createRecordingLineClient(): RecordingLineClient {
  const sent: SentMessage[] = [];
  return {
    sent,
    async reply(replyToken, messages) {
      sent.push({ kind: "reply", replyToken, messages: structuredClone(messages) });
    },
    async push(to, messages) {
      sent.push({ kind: "push", to, messages: structuredClone(messages) });
    },
  };
}
