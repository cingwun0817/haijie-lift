// 使用者首頁「我的預約」的日期（#194）：不是今年的日期加上年份，今年的不寫。
// 可預約的自走車（#226）：選廠區、列車、沒有空車和已有預約的提醒。
// 按「預約」後的確認面板（#228）：內容、開啟 LINE 的連結，以及改成複製文字的情況。
// 未充電違規卡片的「罰款已收訖」（#206）：本月和上個月有標記的各一行，本月在上。
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { UserPlatformView, UserSite } from "@/platform/user-view";
import { readReservationText } from "@/reservation/reservation-text";
import { ReserveConfirm } from "./reserve-panel";
import { UserHome } from "./user-home";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./session-actions", () => ({ logoutAction: async () => {} }));

const home = (date: string, endDate: string, fines = { month: "2026-12", current: false, lastMonth: "2026-11", last: false }, available: Partial<UserPlatformView> = {}) => {
  const view: UserPlatformView = {
    today: "2026-12-22",
    startWindow: { from: "2026-12-22", to: "2027-01-21" },
    range: { from: "2026-12-22", to: "2026-12-22" },
    sites: [],
    site: null,
    lifts: [],
    held: [],
    mine: [{ id: 1, date, endDate, activeDays: 2, code: "3", name: "剪刀式", siteName: "北廠", note: "", cancellable: true, endableEarly: false }],
    uncharged: {
      month: fines.month,
      count: 0,
      violations: [],
      fineReceived: fines.current,
      lastMonth: { month: fines.lastMonth, fineReceived: fines.last },
    },
    ...available,
  };
  return renderToStaticMarkup(createElement(UserHome, { name: "王小明", roleLabel: "使用者", view, accountId: "@123abcde" }));
};

describe("使用者首頁的我的預約", () => {
  it.each([
    ["明年的預約兩端都加年份", "2027-01-04", "2027-01-05", "2027/1/4（一）–2027/1/5（二）"],
    ["跨年的預約只有明年那一端加年份", "2026-12-30", "2027-01-02", "12/30（三）–2027/1/2（六）"],
    ["今年的預約不寫年份", "2026-12-24", "2026-12-25", "12/24（四）–12/25（五）"],
  ])("%s", (_, date, endDate, label) => {
    expect(home(date, endDate)).toContain(`>${label}<`);
  });
});

describe("使用者首頁的罰款已收訖", () => {
  /** 卡片上依序列出的收訖說明 */
  const shown = (month: string, current: boolean, lastMonth: string, last: boolean) => {
    const html = home("2026-12-24", "2026-12-25", { month, current, lastMonth, last });
    return { html, lines: html.match(/\d{4} 年 \d{1,2} 月的未充電罰款已收訖/g) ?? [] };
  };

  it.each([
    ["只有上個月有標記，本月沒有違規也顯示", "2026-12", false, "2026-11", true, ["2026 年 11 月的未充電罰款已收訖"]],
    ["只有本月有標記", "2026-12", true, "2026-11", false, ["2026 年 12 月的未充電罰款已收訖"]],
    ["兩個月都有標記時各一行，本月在上", "2026-12", true, "2026-11", true, ["2026 年 12 月的未充電罰款已收訖", "2026 年 11 月的未充電罰款已收訖"]],
    ["1 月時上個月寫去年 12 月", "2027-01", false, "2026-12", true, ["2026 年 12 月的未充電罰款已收訖"]],
  ])("%s", (_, month, current, lastMonth, last, lines) => {
    expect(shown(month, current, lastMonth, last).lines).toEqual(lines);
  });

  it("都沒有標記時不顯示，也不寫尚未收訖；卡片標題和本月次數照舊", () => {
    const { html, lines } = shown("2026-12", false, "2026-11", false);

    expect(lines).toEqual([]);
    expect(html).not.toContain("收訖");
    expect(html).toContain("本月未充電違規");
    expect(html).toContain("2026 年 12 月共 0 次");
    expect(html).toContain("本月沒有未充電違規");
  });
});

describe("使用者首頁的可預約的自走車", () => {
  const north: UserSite = { id: 1, name: "北部廠區", total: 8, available: 2 };
  const south: UserSite = { id: 2, name: "南部廠區", total: 3, available: 1 };
  const full = (site: UserSite): UserSite => ({ ...site, available: 0 });
  /** 畫面上的文字，標籤都換成分隔線 */
  const shown = (available: Partial<UserPlatformView>) =>
    home("2026-12-24", "2026-12-25", undefined, available).replace(/<style[\s\S]*?<\/style>|<!-- -->/g, "").replace(/(<[^>]+>)+/g, "|");

  it("標題是可預約的自走車，日期欄位顯示開始日和結束日，並寫共幾天", () => {
    const range = { from: "2026-12-30", to: "2027-01-01" };
    const html = home("2026-12-24", "2026-12-25", undefined, { sites: [north], range });

    expect(html).toContain(">可預約的自走車<");
    expect(html).toMatch(/value="2026\/12\/30[^"]*"/);
    expect(html).toMatch(/value="2027\/01\/01[^"]*"/);
    expect(shown({ range })).toContain("|共 3 天|");
  });

  it("還沒選廠區時，每個廠區一個按鈕，附可預約台數，沒有「全部廠區」", () => {
    const text = shown({ sites: [north, full(south)] });

    expect(text).toContain("|選擇廠區|北部廠區|2 台可預約|南部廠區|已無空車|");
    expect(text).not.toContain("全部廠區");
    expect(text).not.toContain("更換");
  });

  it("選好廠區後收成一列，可以更換；每台車顯示車號和名稱，有報修的標示已有人報修", () => {
    const text = shown({
      sites: [north, south],
      site: north,
      lifts: [
        { liftId: 1, code: "A-02", name: "二號自走車", reported: false },
        { liftId: 2, code: "A-05", name: "五號自走車", reported: true },
      ],
    });

    // antd 預設在兩個字的按鈕中間加空格；實際畫面由 Providers 關掉
    expect(text).toContain("|北部廠區| · 8 台中有 2 台可預約|更 換|");
    expect(text).toContain("|A-02|二號自走車|預 約|A-05|已有人報修|五號自走車|預 約|");
    expect(text).not.toContain("南部廠區");
  });

  it("這個廠區沒有空車時，列出其他有空車的廠區", () => {
    const text = shown({ sites: [full(north), south, full({ ...south, id: 3, name: "中部廠區" })], site: full(north) });

    expect(text).toContain("|這段日期北部廠區沒有可預約的自走車|其他廠區還有空車：|南部廠區|1 台可預約|");
    expect(text).not.toContain("中部廠區");
  });

  it("所有廠區都沒有空車時，請使用者換一段日期", () => {
    const sites = [full(north), full(south)];

    expect(shown({ sites, site: sites[0] })).toContain("其他廠區也沒有空車，請換一段日期。");
    expect(shown({ sites })).toContain("這段日期所有廠區都沒有空車，請換一段日期。");
  });

  it("這段日期已經有預約時，在清單上方提醒，車照列", () => {
    const text = shown({
      sites: [north],
      site: north,
      lifts: [{ liftId: 1, code: "A-02", name: "二號自走車", reported: false }],
      held: [{ range: { from: "2026-12-30", to: "2027-01-01" }, code: "A-01", siteName: "北部廠區" }],
    });

    expect(text).toMatch(/提醒：你在 12\/30（三）–2027\/1\/1（五）已經預約了 北部廠區 A-01。.*\|A-02\|/);
  });
});

describe("按「預約」後的確認面板", () => {
  const text = "預約自走車 北部廠區 A-02 2026/12/30–2027/01/01";
  const panel = (props: { accountId?: string | null; canOpenLine?: boolean } = {}) =>
    renderToStaticMarkup(
      createElement(ReserveConfirm, {
        lift: { liftId: 1, siteName: "北部廠區", code: "A-02", range: { from: "2026-12-30", to: "2027-01-01" } },
        today: "2026-12-22",
        accountId: "@123abcde",
        canOpenLine: true,
        ...props,
      }),
    );

  it("列出廠區、車號、日期和天數，寫明還要到 LINE 完成", () => {
    const shown = panel().replace(/(<[^>]+>)+/g, "|");

    expect(shown).toContain("|廠區|北部廠區|車號|A-02|日期|12/30（三）–2027/1/1（五）|天數|共 3 天|");
    expect(shown).toContain("到 LINE 按傳送後，再依指示完成預約");
  });

  it("主按鈕開啟官方帳號的聊天室，帶的文字聊天室看得懂", () => {
    const html = panel();
    const [, account, query] = html.match(/href="https:\/\/line\.me\/R\/oaMessage\/([^/]+)\/\?([^"]+)"/) ?? [];

    expect(html).toContain("到 LINE 預約");
    expect(html).not.toContain("複製");
    expect(account).toBe("%40123abcde");
    expect(decodeURIComponent(query)).toBe(text);
    expect(readReservationText(decodeURIComponent(query))).toEqual({
      endsWithDate: true,
      label: "北部廠區 A-02",
      range: { from: "2026-12-30", to: "2027-01-01" },
    });
  });

  it.each([
    ["用電腦開啟", { canOpenLine: false }],
    ["取不出官方帳號 ID", { accountId: null }],
  ])("%s時改成顯示預約文字和複製按鈕", (_, props) => {
    const html = panel(props);

    expect(html).toContain(`>${text}<`);
    expect(html).toContain("貼到 LINE 官方帳號的聊天室傳送");
    expect(html).toMatch(/複 ?製<\/span><\/button>/);
    expect(html).not.toContain("到 LINE 預約");
    expect(html).not.toContain("line.me");
  });
});
