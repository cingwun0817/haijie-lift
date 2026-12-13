// LINE Messaging API webhook 事件的型別（只列出這個系統用到的部分）。
// https://developers.line.biz/en/reference/messaging-api/#webhook-event-objects

export type EventSource = { type: "user"; userId: string } | { type: "group" | "room"; userId?: string };

type EventBase = {
  source: EventSource;
  timestamp: number;
  mode: "active" | "standby";
  webhookEventId: string;
  deliveryContext: { isRedelivery: boolean };
};

export type FollowEvent = EventBase & { type: "follow"; replyToken: string };
export type UnfollowEvent = EventBase & { type: "unfollow" };
export type MessageEvent = EventBase & {
  type: "message";
  replyToken: string;
  message: { type: "text"; id: string; text: string } | { type: Exclude<string, "text">; id: string };
};
/** 點圖文選單或按鈕；日期選擇器選好的日期在 params.date（YYYY-MM-DD） */
export type PostbackEvent = EventBase & {
  type: "postback";
  replyToken: string;
  postback: { data: string; params?: { date?: string } };
};

export type WebhookEvent = FollowEvent | UnfollowEvent | MessageEvent | PostbackEvent;

export type WebhookBody = { destination: string; events: WebhookEvent[] };
