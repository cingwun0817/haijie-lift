// 送給 LINE 的訊息（只列出這個系統用到的種類和欄位）。
// https://developers.line.biz/en/reference/messaging-api/#message-objects

/** 按下後送出 postback 事件；displayText 會以使用者的名義顯示在聊天室 */
export type PostbackAction = { type: "postback"; label: string; data: string; displayText?: string };
/** 日期選擇器：選好的日期放在 postback 事件的 params.date */
export type DatePickerAction = {
  type: "datetimepicker";
  label: string;
  data: string;
  mode: "date";
  initial: string;
  min: string;
  max: string;
};
/** 開啟網址（例如平台首頁） */
export type UriAction = { type: "uri"; label: string; uri: string };
export type LineAction = PostbackAction | DatePickerAction | UriAction;

type Spacing = "none" | "xs" | "sm" | "md" | "lg" | "xl" | "xxl";

export type FlexText = {
  type: "text";
  text: string;
  size?: "xxs" | "xs" | "sm" | "md" | "lg" | "xl" | "xxl";
  weight?: "regular" | "bold";
  color?: string;
  wrap?: boolean;
  flex?: number;
  margin?: Spacing;
  align?: "start" | "end" | "center";
  gravity?: "top" | "bottom" | "center";
};
export type FlexButton = {
  type: "button";
  action: LineAction;
  style?: "primary" | "secondary" | "link";
  color?: string;
  height?: "sm" | "md";
  flex?: number;
  margin?: Spacing;
  gravity?: "top" | "bottom" | "center";
};
export type FlexSeparator = { type: "separator"; margin?: Spacing; color?: string };
export type FlexBox = {
  type: "box";
  layout: "vertical" | "horizontal" | "baseline";
  contents: FlexComponent[];
  spacing?: Spacing;
  margin?: Spacing;
  flex?: number;
  backgroundColor?: string;
  cornerRadius?: "none" | "xs" | "sm" | "md" | "lg" | "xl" | "xxl";
  paddingAll?: Spacing;
  paddingStart?: Spacing;
  paddingEnd?: Spacing;
  width?: string;
  alignItems?: "flex-start" | "center" | "flex-end";
};
export type FlexComponent = FlexBox | FlexText | FlexButton | FlexSeparator;
export type FlexBubble = {
  type: "bubble";
  size?: "nano" | "micro" | "deca" | "hecto" | "kilo" | "mega" | "giga";
  header?: FlexBox;
  body?: FlexBox;
  footer?: FlexBox;
  styles?: { header?: { backgroundColor?: string } };
};
export type FlexCarousel = { type: "carousel"; contents: FlexBubble[] };

/** 快速回覆：顯示在聊天室下方的按鈕，按下後就收起；只有一次回覆的最後一則訊息上的會顯示 */
export type QuickReplyItem = { type: "action"; action: PostbackAction | DatePickerAction };
export type QuickReply = { items: QuickReplyItem[] };

export type TextMessage = { type: "text"; text: string; quickReply?: QuickReply };
/** Flex 訊息；altText 顯示在通知和聊天列表 */
export type FlexMessage = { type: "flex"; altText: string; contents: FlexBubble | FlexCarousel; quickReply?: QuickReply };

export type LineMessage = TextMessage | FlexMessage;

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
