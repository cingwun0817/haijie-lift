// 使用者首頁「我的預約」的日期（#194）：不是今年的日期加上年份，今年的不寫。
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

const home = (date: string, endDate: string) => {
  const view: UserPlatformView = {
    window: { from: "2026-12-22", to: "2027-01-05" },
    date: "2026-12-22",
    siteId: null,
    sites: [],
    days: [],
    mine: [{ id: 1, date, endDate, activeDays: 2, code: "3", name: "剪刀式", siteName: "北廠", note: "", cancellable: true, endableEarly: false }],
    uncharged: { month: "2026-12", count: 0, violations: [], fineReceived: false },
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
