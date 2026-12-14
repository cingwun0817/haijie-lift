import { describe, expect, it } from "vitest";
import { RICH_MENU_ITEMS, richMenuDefinition } from "./rich-menu";

describe("圖文選單", () => {
  it("有 4 格：預約自走車、我的預約、報修、開啟平台", () => {
    expect(RICH_MENU_ITEMS.map((item) => item.label)).toEqual(["預約自走車", "我的預約", "報修", "開啟平台"]);
  });

  it("「開啟平台」開啟平台網址，其他三格送出原本的 postback", () => {
    const menu = richMenuDefinition("https://lift.example.com/");

    expect(menu.areas.map((a) => a.action)).toEqual([
      { type: "postback", label: "預約自走車", data: "action=reserve", displayText: "預約自走車" },
      { type: "postback", label: "我的預約", data: "action=my-reservations", displayText: "我的預約" },
      { type: "postback", label: "報修", data: "action=repair", displayText: "報修" },
      { type: "uri", label: "開啟平台", uri: "https://lift.example.com/" },
    ]);
  });

  it("四格以 2 × 2 排滿整個選單，不重疊", () => {
    const menu = richMenuDefinition("https://lift.example.com/");

    expect(menu.size).toEqual({ width: 2500, height: 1686 });
    expect(menu.areas.map((a) => a.bounds)).toEqual([
      { x: 0, y: 0, width: 1250, height: 843 },
      { x: 1250, y: 0, width: 1250, height: 843 },
      { x: 0, y: 843, width: 1250, height: 843 },
      { x: 1250, y: 843, width: 1250, height: 843 },
    ]);
  });
});
