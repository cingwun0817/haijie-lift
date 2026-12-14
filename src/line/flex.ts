import type {
  DatePickerAction,
  FlexBox,
  FlexBubble,
  FlexComponent,
  FlexMessage,
  LineAction,
  PostbackAction,
  QuickReply,
  TextMessage,
} from "./client";

// 組 LINE 訊息用的小工具：快速回覆、Flex 的列表列、收據和通知卡。
// 各項上限見 https://developers.line.biz/en/reference/messaging-api/#message-objects

/** LINE 的上限 */
export const LINE_LIMITS = {
  /** 一則快速回覆最多 13 個按鈕 */
  quickReplyItems: 13,
  /** 快速回覆按鈕的文字最多 20 個字 */
  quickReplyLabel: 20,
  /** Flex 裡按鈕的文字最多 40 個字 */
  buttonLabel: 40,
  /** postback 的 displayText 最多 300 個字 */
  displayText: 300,
  /** Flex 訊息的替代文字最多 1500 個字 */
  altText: 1500,
  /** 一組輪播最多 12 張泡泡 */
  carouselBubbles: 12,
  /** 一張泡泡的 JSON 最多 30 KB */
  bubbleBytes: 30_000,
  /** 一組輪播的 JSON 最多 50 KB */
  carouselBytes: 50_000,
  /** 一次回覆或推播最多 5 則訊息 */
  messages: 5,
} as const;

export const COLOR = {
  primary: "#2563eb",
  text: "#0f172a",
  muted: "#64748b",
  /** 可預約 */
  ok: "#16a34a",
  /** 已被預約 */
  taken: "#94a3b8",
  /** 已有人報修 */
  warn: "#ca8a04",
  /** 維修中、取消 */
  danger: "#dc2626",
  white: "#ffffff",
};

/** 超過上限時截斷，最後一個字換成「…」；以字（code point）計算 */
export function truncate(label: string, max: number): string {
  const chars = [...label];
  return chars.length <= max ? label : `${chars.slice(0, max - 1).join("")}…`;
}

/** 截斷 postback 按鈕的文字和 displayText，符合 LINE 的上限 */
function fitAction<A extends LineAction>(action: A, labelMax: number): A {
  const fitted = { ...action, label: truncate(action.label, labelMax) };
  if (fitted.type === "postback" && fitted.displayText) {
    fitted.displayText = truncate(fitted.displayText, LINE_LIMITS.displayText);
  }
  return fitted;
}

/** 快速回覆；超過 13 個時只放前 13 個（呼叫端應該先避免這種情況） */
export function quickReply(actions: (PostbackAction | DatePickerAction)[]): QuickReply {
  return {
    items: actions
      .slice(0, LINE_LIMITS.quickReplyItems)
      .map((action) => ({ type: "action", action: fitAction(action, LINE_LIMITS.quickReplyLabel) })),
  };
}

/** 附快速回覆的文字訊息 */
export function textWithQuickReply(text: string, actions: (PostbackAction | DatePickerAction)[]): TextMessage {
  return { type: "text", text, quickReply: quickReply(actions) };
}

export function flex(altText: string, contents: FlexMessage["contents"]): FlexMessage {
  return { type: "flex", altText: truncate(altText, LINE_LIMITS.altText), contents };
}

export function button(action: LineAction, options: Omit<Extract<FlexComponent, { type: "button" }>, "type" | "action"> = {}) {
  return { type: "button" as const, height: "sm" as const, ...options, action: fitAction(action, LINE_LIMITS.buttonLabel) };
}

export function vbox(contents: FlexComponent[], options: Omit<FlexBox, "type" | "layout" | "contents"> = {}): FlexBox {
  return { type: "box", layout: "vertical", contents, ...options };
}

/** 收據和通知卡的一列：左邊是欄位名稱，右邊是內容 */
export function field(label: string, value: string, color: string = COLOR.text): FlexBox {
  return {
    type: "box",
    layout: "baseline",
    spacing: "md",
    contents: [
      { type: "text", text: label, size: "sm", color: COLOR.muted, flex: 2 },
      { type: "text", text: value, size: "sm", color, wrap: true, flex: 5 },
    ],
  };
}

/** 有色塊標題的卡片：收據、推播通知、取消確認都用它 */
export function card({
  title,
  subtitle,
  color,
  body,
  buttons = [],
}: {
  title: string;
  subtitle?: string;
  color: string;
  body: FlexComponent[];
  buttons?: Extract<FlexComponent, { type: "button" }>[];
}): FlexBubble {
  const header: FlexComponent[] = [{ type: "text", text: title, weight: "bold", size: "lg", color: COLOR.white, wrap: true }];
  if (subtitle) header.push({ type: "text", text: subtitle, size: "sm", color: COLOR.white, wrap: true });
  return {
    type: "bubble",
    size: "kilo",
    header: vbox(header, { spacing: "xs" }),
    styles: { header: { backgroundColor: color } },
    body: vbox(body, { spacing: "sm" }),
    ...(buttons.length > 0
      ? { footer: vbox([{ type: "box", layout: "horizontal", spacing: "sm", contents: buttons }]) }
      : {}),
  };
}

/** 一張泡泡列出很多台車時的一列：車號和名稱、狀態，以及右邊的按鈕（沒有按鈕時留白，讓各列對齊） */
export function listRow({
  title,
  subtitle,
  status,
  note,
  action,
  actionColor,
}: {
  title: string;
  subtitle: string;
  status?: { label: string; color: string };
  /** 狀態下方的小字，例如「已有人報修」 */
  note?: { label: string; color: string };
  action?: PostbackAction;
  actionColor?: string;
}): FlexBox {
  const right: FlexComponent[] = [];
  if (status) right.push({ type: "text", text: status.label, size: "sm", weight: "bold", color: status.color, wrap: true });
  if (note) right.push({ type: "text", text: note.label, size: "xxs", color: note.color, wrap: true });
  return {
    type: "box",
    layout: "horizontal",
    spacing: "sm",
    contents: [
      vbox(
        [
          { type: "text", text: title, size: "sm", weight: "bold", color: COLOR.text, wrap: true },
          { type: "text", text: subtitle, size: "xxs", color: COLOR.muted, wrap: true },
        ],
        { flex: 4 },
      ),
      vbox(right, { flex: 4 }),
      action
        ? { ...button(action, { style: "primary", color: actionColor, flex: 3 }), gravity: "center" }
        : vbox([], { flex: 3 }),
    ],
  };
}

/** JSON 的位元組數；LINE 以此計算訊息大小 */
export function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}
