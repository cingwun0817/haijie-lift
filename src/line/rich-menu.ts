// 圖文選單（4 格）：預約自走車、我的預約、報修、開啟平台。
// 前三格送出 postback 給 LINE 轉接層處理；「開啟平台」直接開啟平台網址（v1 不使用 LIFF）。
// richMenuDefinition() 產生的物件可以直接送給 Messaging API 的建立圖文選單 API，
// 開發模式的 LINE 模擬器也依 RICH_MENU_ITEMS 畫出選單。

import { MENU_ACTIONS, menuPostbackData, type MenuAction } from "./adapter";

export type RichMenuItem =
  | { kind: "postback"; key: MenuAction; label: string }
  | { kind: "platform"; key: "platform"; label: string };

/** 圖文選單的 4 格，依左上、右上、左下、右下的順序 */
export const RICH_MENU_ITEMS: readonly RichMenuItem[] = [
  { kind: "postback", key: MENU_ACTIONS.reserve, label: "預約自走車" },
  { kind: "postback", key: MENU_ACTIONS.myReservations, label: "我的預約" },
  { kind: "postback", key: MENU_ACTIONS.repair, label: "報修" },
  { kind: "platform", key: "platform", label: "開啟平台" },
];

type RichMenuAction =
  | { type: "postback"; label: string; data: string; displayText: string }
  | { type: "uri"; label: string; uri: string };

export type RichMenuDefinition = {
  size: { width: number; height: number };
  selected: boolean;
  name: string;
  chatBarText: string;
  areas: { bounds: { x: number; y: number; width: number; height: number }; action: RichMenuAction }[];
};

/**
 * 圖文選單的圖片（相對於 repo 根目錄），尺寸和 richMenuDefinition() 相同。
 * 原稿是同一個資料夾的 rich-menu.svg；改了選單的格子或文字，也要重新產生這張圖。
 */
export const RICH_MENU_IMAGE_PATH = "assets/line/rich-menu.png";

/** LINE 圖文選單的大尺寸：2500 × 1686，切成 2 × 2 四格 */
const WIDTH = 2500;
const HEIGHT = 1686;

/** Messaging API 的圖文選單定義；platformUrl 是「開啟平台」要開的平台網址 */
export function richMenuDefinition(platformUrl: string): RichMenuDefinition {
  const cellWidth = WIDTH / 2;
  const cellHeight = HEIGHT / 2;
  return {
    size: { width: WIDTH, height: HEIGHT },
    selected: true,
    name: "自走車預約",
    chatBarText: "選單",
    areas: RICH_MENU_ITEMS.map((item, i) => ({
      bounds: { x: (i % 2) * cellWidth, y: Math.floor(i / 2) * cellHeight, width: cellWidth, height: cellHeight },
      action:
        item.kind === "platform"
          ? { type: "uri", label: item.label, uri: platformUrl }
          : { type: "postback", label: item.label, data: menuPostbackData(item.key), displayText: item.label },
    })),
  };
}
