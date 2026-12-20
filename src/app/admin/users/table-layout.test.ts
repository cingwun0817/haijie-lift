// 使用者表格在筆電寬度不用橫向捲動（#147）
import { describe, expect, it } from "vitest";
import { desktopContentWidth } from "../layout-size";
import { USER_COLUMN_WIDTH, USER_TABLE_COLUMNS, USER_TABLE_SCROLL_X, userDetails } from "./table-layout";

describe("使用者表格的欄寬", () => {
  it("1440px 寬時所有欄位加起來放得下內容區，不用橫向捲動", () => {
    expect(USER_TABLE_SCROLL_X).toBeLessThanOrEqual(desktopContentWidth(1440));
  });

  it("橫向捲動的寬度等於每一欄的寬度加總", () => {
    const sum = Object.values(USER_COLUMN_WIDTH).reduce((a, b) => a + b, 0);
    expect(USER_TABLE_SCROLL_X).toBe(sum);
  });

  it("表格的欄位是名字、狀態、角色、電話、工種、預約天數、備註和操作，不含 LINE 綁定和加入時間", () => {
    expect(USER_TABLE_COLUMNS).toEqual(["name", "status", "role", "phone", "trade", "reservationDays", "note", "actions"]);
  });
});

describe("滑過名字時顯示的資料", () => {
  it("列出 LINE user ID 和台北時間的加入時間", () => {
    expect(userDetails({ lineUserId: "U1234567890abcdef", createdAt: new Date("2026-12-01T02:30:00Z") })).toEqual([
      { label: "LINE user ID", value: "U1234567890abcdef" },
      { label: "加入時間", value: "2026/12/01 10:30" },
    ]);
  });
});
