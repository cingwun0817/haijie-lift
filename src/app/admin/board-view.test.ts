// 車況表首頁「可預約的自走車」的標籤（#245）：車名太長時在標籤裡換行，手機上整頁不會被撐寬。
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BoardView } from "./board-view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  usePathname: () => "/admin",
  useSearchParams: () => new URLSearchParams(),
}));
// Server Action 會連到資料庫；這裡只看畫面，不執行操作
vi.mock("./reservations/actions", () => ({}));

/** 可預約的自走車只有一台、名稱是 name 時，那一個標籤的 style 和文字 */
const tag = (name: string) => {
  const html = renderToStaticMarkup(
    createElement(BoardView, {
      board: { dates: ["2026-12-23"], lastStart: "2027-02-04", hasNext: true, rows: [] },
      today: "2026-12-23",
      viewerUserId: null,
      date: "2026-12-23",
      site: null,
      sites: [{ id: 1, name: "南部廠區" }],
      users: [],
      available: [{ id: 1, code: "B-03", serialNumber: "SN-1", name, siteId: 1, siteName: "南部廠區" }],
    }),
  );
  const [, attributes, content] = html.match(/<span ([^>]*ant-tag-green[^>]*)>(.*?<\/span><span[^>]*>.*?<\/span>)<\/span>/) ?? [];
  return { style: attributes?.match(/style="([^"]*)"/)?.[1].split(";") ?? [], text: content?.replace(/<[^>]*>/g, "") };
};

describe("可預約的自走車的標籤", () => {
  it("車名 255 字時標籤不超過容器寬度，在標籤裡換行", () => {
    expect(tag("長".repeat(255)).style).toEqual(expect.arrayContaining(["max-width:100%", "white-space:normal", "overflow-wrap:anywhere"]));
  });

  it("車名 255 字時完整顯示，不截斷", () => {
    const name = "長".repeat(255);
    expect(tag(name).text).toBe(`南部廠區 B-03${name}`);
  });

  it("短車名的標籤內距和字級不變", () => {
    const { style, text } = tag("剪刀式");
    expect(text).toBe("南部廠區 B-03剪刀式");
    expect(style).toEqual(expect.arrayContaining(["padding:4px 10px", "font-size:14px"]));
  });
});
