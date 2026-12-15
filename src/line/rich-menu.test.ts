import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RICH_MENU_IMAGE_PATH, RICH_MENU_ITEMS, richMenuDefinition } from "./rich-menu";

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

  it("附上的圖片是 PNG，尺寸和選單定義相同，符合 LINE 的規格（1 MB 以內、寬 800–2500、高 250 以上、寬高比 1.45 以上）", () => {
    const png = readFileSync(RICH_MENU_IMAGE_PATH);
    // PNG 簽章後第一個區塊是 IHDR，寬和高各 4 bytes
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
    const size = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };

    expect(size).toEqual(richMenuDefinition("https://lift.example.com/").size);
    expect(png.length).toBeLessThanOrEqual(1024 * 1024);
    expect(size.width).toBeGreaterThanOrEqual(800);
    expect(size.width).toBeLessThanOrEqual(2500);
    expect(size.height).toBeGreaterThanOrEqual(250);
    expect(size.width / size.height).toBeGreaterThanOrEqual(1.45);
  });
});
