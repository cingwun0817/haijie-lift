// 後台選單「未充電違規」的數字、提示文字和連結（#205）
import { describe, expect, it } from "vitest";
import { unchargedNav } from "./uncharged-nav";

const counts = (last: number, current: number) => ({
  lastMonth: { month: "2026-11", people: last },
  thisMonth: { month: "2026-12", people: current },
});

describe("選單的達 3 次未收訖", () => {
  it("兩個月都沒有人：數字是 0、沒有文字，連到本月", () => {
    expect(unchargedNav(counts(0, 0))).toEqual({ people: 0, text: "", href: "/admin/uncharged" });
  });

  it("只有上個月有人：只寫上個月，連到上個月", () => {
    expect(unchargedNav(counts(1, 0))).toEqual({ people: 1, text: "達 3 次未收訖：11 月 1 人", href: "/admin/uncharged?month=2026-11" });
  });

  it("只有本月有人：只寫本月，連到本月（網址不帶月份）", () => {
    expect(unchargedNav(counts(0, 2))).toEqual({ people: 2, text: "達 3 次未收訖：12 月 2 人", href: "/admin/uncharged" });
  });

  it("兩個月都有人：數字相加，上個月寫在前面，連到本月", () => {
    expect(unchargedNav(counts(1, 2))).toEqual({ people: 3, text: "達 3 次未收訖：11 月 1 人、12 月 2 人", href: "/admin/uncharged" });
  });
});
