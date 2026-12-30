// 車況表首頁「可預約的自走車」的標籤（#245）：車名太長時在標籤裡換行，手機上整頁不會被撐寬。車況表的列和標籤以出廠序號稱呼自走車（#266）。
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
    expect(tag(name).text).toBe(`南部廠區 SN-1${name}`);
  });

  it("短車名的標籤內距和字級不變", () => {
    const { style, text } = tag("剪刀式");
    expect(text).toBe("南部廠區 SN-1剪刀式");
    expect(style).toEqual(expect.arrayContaining(["padding:4px 10px", "font-size:14px"]));
  });
});

describe("車況表的列（#266）", () => {
  const cell = (canReserve: boolean) => ({
    date: "2026-12-23",
    state: canReserve ? ("available" as const) : ("empty" as const),
    canReserve,
    canManage: false,
    elsewhereSiteName: null,
    reservationId: null,
    reservationStart: null,
    reservationEnd: null,
    activeFrom: null,
    activeTo: null,
    userId: null,
    userName: null,
    userPhone: null,
    userTrade: null,
    note: "",
    lineNotification: null,
    reassignment: null,
  });
  /** 只有一列；lift 是這一列的車（標題用車子現在的出廠序號，code 是這一列的車號） */
  const render = (lift: { code: string | null; serialNumber: string; name: string }, canReserve = true) =>
    renderToStaticMarkup(
      createElement(BoardView, {
        board: {
          dates: ["2026-12-23"],
          lastStart: "2027-02-04",
          hasNext: true,
          rows: [{ lift: { id: 1, siteId: 1, siteName: "北部廠區", ...lift }, current: true, retired: false, openRepairs: 0, cells: [cell(canReserve)] }],
        },
        today: "2026-12-23",
        viewerUserId: null,
        date: "2026-12-23",
        site: null,
        sites: [{ id: 1, name: "北部廠區" }],
        users: [],
        available: [],
      }),
    );
  const textOf = (html: string) => html.replace(/<[^>]*>/g, "");

  it("標題是出廠序號（粗體），灰字是車號和車名", () => {
    const html = render({ code: "3", serialNumber: "19827", name: "三號車" });
    expect(html).toMatch(/<strong>19827<\/strong>/);
    expect(textOf(html)).toContain("19827");
    expect(textOf(html)).toContain("3　三號車");
  });

  it("手機上隱藏的是車號，不是出廠序號", () => {
    const html = render({ code: "3", serialNumber: "19827", name: "三號車" });
    expect(html).toMatch(/<span class="[^"]*liftCode[^"]*">3　<\/span>三號車/);
  });

  it("沒有車號的車灰字寫「進場檢查中」，標題仍是出廠序號", () => {
    const html = render({ code: null, serialNumber: "19827", name: "三號車" });
    expect(html).toMatch(/<strong>19827<\/strong>/);
    expect(textOf(html)).toContain("進場檢查中　三號車");
  });

  it("可以補登的格子，按鈕的說明用「廠區＋出廠序號」", () => {
    const html = render({ code: "3", serialNumber: "19827", name: "三號車" });
    expect(html).toContain('aria-label="補登 12/23（三） 北部廠區 19827"');
  });
});
