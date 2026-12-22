// 預約管理表格的欄寬：備註有最小寬度，筆電寬度不用橫向捲動（#193）
import { describe, expect, it } from "vitest";
import { desktopContentWidth } from "../layout-size";
import { RESERVATION_COLUMN_WIDTH, RESERVATION_TABLE_COLUMNS, RESERVATION_TABLE_SCROLL_X } from "./table-layout";

describe("預約管理表格的欄寬", () => {
  it("1440px 寬時所有欄位加起來放得下內容區，不用橫向捲動", () => {
    expect(RESERVATION_TABLE_SCROLL_X).toBeLessThanOrEqual(desktopContentWidth(1440));
  });

  it("橫向捲動的寬度等於每一欄的寬度加總", () => {
    const sum = Object.values(RESERVATION_COLUMN_WIDTH).reduce((a, b) => a + b, 0);
    expect(RESERVATION_TABLE_SCROLL_X).toBe(sum);
  });

  it("備註至少 160px", () => {
    expect(RESERVATION_COLUMN_WIDTH.note).toBeGreaterThanOrEqual(160);
  });

  it("表格的欄位依序是日期範圍、有效天數、自走車、預約人、建立時間、備註、狀態、操作", () => {
    expect(RESERVATION_TABLE_COLUMNS).toEqual(["date", "activeDays", "lift", "userName", "createdAt", "note", "status", "actions"]);
  });
});
