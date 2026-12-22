// 自走車表格在筆電寬度不用橫向捲動（#220）
import { describe, expect, it } from "vitest";
import { desktopContentWidth } from "../layout-size";
import { LIFT_TABLE_SCROLL_X } from "./table-layout";

describe("自走車表格的欄寬", () => {
  it("1440px 寬時所有欄位加起來放得下內容區，不用橫向捲動", () => {
    expect(LIFT_TABLE_SCROLL_X).toBeLessThanOrEqual(desktopContentWidth(1440));
  });
});
