// 設定自走車狀態、換廠區的完成畫面（#172）：被取消的預約逐筆標出 LINE 通知的結果，上方列出發送失敗的人名；不是今年的日期加上年份（#194）。
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { NotifiedReservationItem } from "../reservations/reservation-rows";
import { CancelledDone } from "./cancelled-reservations";

const item = (id: number, userName: string, notification: NotifiedReservationItem["notification"]): NotifiedReservationItem => ({
  id,
  date: "2026-12-24",
  endDate: "2026-12-25",
  userId: userName === "王小明" ? 5 : 6,
  userName,
  liftLabel: "北廠 3",
  notification,
});
const done = (cancelled: NotifiedReservationItem[]) =>
  renderToStaticMarkup(createElement(CancelledDone, { change: "已設為維修中", cancelled, today: "2026-12-22", onClose: () => {} }));

describe("自走車異動的完成畫面", () => {
  it("每一筆預約標出「已發送」或「發送失敗」，發送失敗用紅字", () => {
    const html = done([item(1, "王小明", "failed"), item(2, "李大華", "sent")]);

    expect(html).toContain("已設為維修中，並取消了以下 2 筆預約");
    expect(html).toMatch(/王小明<.*ant-typography-danger[^>]*>發送失敗<.*李大華<.*ant-typography-secondary[^>]*>已發送</);
  });

  it("有人發送失敗時，上方提示寫出名字；都已發送時沒有提示", () => {
    expect(done([item(1, "王小明", "failed"), item(2, "李大華", "failed"), item(3, "王小明", "failed")])).toContain(
      "LINE 通知發送失敗：王小明、李大華，請另外聯絡",
    );
    expect(done([item(1, "王小明", "sent")])).not.toContain("發送失敗");
  });

  it.each([
    ["明年的預約兩端都加年份", "2027-01-04", "2027-01-05", "2027/1/4（一）–2027/1/5（二）"],
    ["跨年的預約只有明年那一端加年份", "2026-12-30", "2027-01-02", "12/30（三）–2027/1/2（六）"],
    ["今年的預約不寫年份", "2026-12-24", "2026-12-25", "12/24（四）–12/25（五）"],
  ])("%s", (_, date, endDate, label) => {
    expect(done([{ ...item(1, "王小明", "sent"), date, endDate }])).toContain(`>${label}<`);
  });
});
