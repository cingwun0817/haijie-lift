// 使用者首頁「我的預約」的日期（#194）：不是今年的日期加上年份，今年的不寫。
// 未充電違規卡片的「罰款已收訖」（#206）：本月和上個月有標記的各一行，本月在上。
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { UserPlatformView } from "@/platform/user-view";
import { UserHome } from "./user-home";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./session-actions", () => ({ logoutAction: async () => {} }));

const home = (date: string, endDate: string, fines = { month: "2026-12", current: false, lastMonth: "2026-11", last: false }) => {
  const view: UserPlatformView = {
    window: { from: "2026-12-22", to: "2027-01-05" },
    date: "2026-12-22",
    siteId: null,
    sites: [],
    days: [],
    mine: [{ id: 1, date, endDate, activeDays: 2, code: "3", name: "剪刀式", siteName: "北廠", note: "", cancellable: true, endableEarly: false }],
    uncharged: {
      month: fines.month,
      count: 0,
      violations: [],
      fineReceived: fines.current,
      lastMonth: { month: fines.lastMonth, fineReceived: fines.last },
    },
  };
  return renderToStaticMarkup(createElement(UserHome, { name: "王小明", roleLabel: "使用者", view }));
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
