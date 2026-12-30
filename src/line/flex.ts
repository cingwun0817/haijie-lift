import { liftSerialLabel } from "@/reservation/types";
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

/**
 * 一張泡泡列出很多台車時（車況卡片、報修選車），每一列顯示的字數上限。
 * 廠區最多 30 台車；這些上限讓最壞情況（全部欄位都是最長值、4 bytes 的字）也在 30 KB 內，見 replies.test.ts。
 */
export const LIST_TEXT_MAX = { site: 10, serial: 15, name: 20, user: 10 } as const;

/**
 * 列表列右邊按鈕的文字最多幾個字。mega 泡泡扣掉左右邊距約 260px，按鈕欄佔 3/11 約 71px，
 * 手機 LINE 上只放得下 2 個中文字；放不下時 LINE 會把文字截成「…」（模擬器不會），見 issue #56。
 */
export const LIST_BUTTON_LABEL_MAX = 2;

/**
 * 佔滿一列的按鈕（例如廠區超過 13 個時的選廠區卡片）的文字最多幾個字。
 * mega 泡泡的按鈕寬約 260px，手機 LINE 上大約放得下 15 個中文字；再多會被截成「…」（模擬器不會），見 issue #56。
 */
export const FULL_WIDTH_BUTTON_LABEL_MAX = 15;

/**
 * 列表裡和列表按鈕的 displayText 用的「廠區＋出廠序號」；太長時從中間截斷，
 * 保留開頭和結尾（例如 JLG-1930ES-A-001 → JLG-193…S-A-001），前段相同的序號仍能區分。
 */
export function listLiftLabel(siteName: string, serialNumber: string): string {
  return liftSerialLabel(truncateMiddle(siteName, LIST_TEXT_MAX.site), truncateMiddle(serialNumber, LIST_TEXT_MAX.serial));
}

/** 超過上限時從中間截斷：保留開頭和結尾，中間換成「…」；以字（code point）計算，結果剛好 max 個字 */
export function truncateMiddle(label: string, max: number): string {
  const chars = [...label];
  if (chars.length <= max) return label;
  const head = Math.floor((max - 1) / 2);
  const tail = max - 1 - head;
  return `${chars.slice(0, head).join("")}…${chars.slice(chars.length - tail).join("")}`;
}

/** 超過上限時截斷，最後一個字換成「…」；以字（code point）計算 */
export function truncate(label: string, max: number): string {
  const chars = [...label];
  return chars.length <= max ? label : `${chars.slice(0, max - 1).join("")}…`;
}

/** 顯示寬度，以一個中文字為 1：半形的英文、數字、空白和符號約佔半個字 */
function displayWidth(label: string): number {
  return [...label].reduce((width, char) => width + (char <= "\u007e" ? 0.5 : 1), 0);
}

/** 顯示寬度（以中文字計）超過上限時截斷，最後換成「…」 */
export function truncateWidth(label: string, max: number): string {
  if (displayWidth(label) <= max) return label;
  const chars = [...label];
  while (chars.length > 0 && displayWidth(chars.join("")) + 1 > max) chars.pop();
  return `${chars.join("")}…`;
}

/** 名稱前後加上固定的文字，組成佔滿一列的按鈕文字；太寬時只截斷名稱，前後的文字（例如日期）保持完整 */
export function fullWidthButtonLabel(prefix: string, name: string, suffix: string): string {
  return prefix + truncateWidth(name, FULL_WIDTH_BUTTON_LABEL_MAX - displayWidth(prefix + suffix)) + suffix;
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
  stackButtons = false,
  size = "kilo",
}: {
  title: string;
  subtitle?: string;
  color: string;
  body: FlexComponent[];
  buttons?: Extract<FlexComponent, { type: "button" }>[];
  /** 按鈕上下排列（例如收據的「我的預約」下面接「取消預約」）；預設左右並排 */
  stackButtons?: boolean;
  /** 按鈕文字較長時用 mega，手機上一列大約放得下 FULL_WIDTH_BUTTON_LABEL_MAX 個字 */
  size?: "kilo" | "mega";
}): FlexBubble {
  const header: FlexComponent[] = [{ type: "text", text: title, weight: "bold", size: "lg", color: COLOR.white, wrap: true }];
  if (subtitle) header.push({ type: "text", text: subtitle, size: "sm", color: COLOR.white, wrap: true });
  return {
    type: "bubble",
    size,
    header: vbox(header, { spacing: "xs" }),
    styles: { header: { backgroundColor: color } },
    body: vbox(body, { spacing: "sm" }),
    ...(buttons.length > 0
      ? {
          footer: stackButtons
            ? vbox(buttons, { spacing: "sm" })
            : vbox([{ type: "box", layout: "horizontal", spacing: "sm", contents: buttons }]),
        }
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
  /** wrap：狀態文字可能很長（例如帶預約人名字）時才換行；固定的短字不加，省下 30 列重複的屬性 */
  status?: { label: string; color: string; wrap?: boolean };
  /** 狀態下方的小字，例如「已有人報修」 */
  note?: { label: string; color: string };
  action?: PostbackAction;
  actionColor?: string;
}): FlexBox {
  const right: FlexComponent[] = [];
  if (status) {
    right.push({ type: "text", text: status.label, size: "sm", weight: "bold", color: status.color, ...(status.wrap ? { wrap: true } : {}) });
  }
  if (note) right.push({ type: "text", text: note.label, size: "xxs", color: note.color });
  // 每列的屬性盡量精簡：一個廠區最多 30 列，每多一個屬性整張泡泡就多約 0.5 KB
  return {
    type: "box",
    layout: "horizontal",
    contents: [
      vbox(
        [
          // 顏色用 LINE 預設的文字色，少一個屬性；30 列時差 0.6 KB
          { type: "text", text: title, size: "sm", weight: "bold", wrap: true },
          { type: "text", text: subtitle, size: "xxs", color: COLOR.muted, wrap: true },
        ],
        { flex: 4 },
      ),
      vbox(right, { flex: 4 }),
      // 按鈕欄的寬度只放得下 LIST_BUTTON_LABEL_MAX 個字；不加 adjustMode: "shrink-to-fit"，30 列會多約 0.8 KB，超出最壞情況的預算
      action ? button(action, { style: "primary", color: actionColor, flex: 3 }) : vbox([], { flex: 3 }),
    ],
  };
}

/** JSON 的位元組數；LINE 以此計算訊息大小 */
export function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}
