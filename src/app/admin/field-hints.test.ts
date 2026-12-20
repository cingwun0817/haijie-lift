import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FieldHint } from "./field-hint";
import { LIFT_CODE_RETIRED_HINT, liftCodeHint, RESERVE_DATES_HINT, REASSIGN_LIFT_HINT, MANAGE_DAYS_HINT, serialNumberHint } from "./field-hints";

describe("欄位旁的 ⓘ 提示說明", () => {
  it("新增自走車的出廠序號：出廠就有、全系統不能重複，已除役的車也算", () => {
    expect(serialNumberHint("create")).toBe("車子出廠就有的編號，全系統不能重複（已除役的車也算）");
  });

  it("編輯自走車的出廠序號：能修正的人看到只在填錯時修正，其他人看到請最高管理者修正", () => {
    expect(serialNumberHint("correct")).toBe("車子出廠就有的編號，只在填錯時修正；全系統不能重複（已除役的車也算）");
    expect(serialNumberHint("readonly")).toBe("車子出廠就有的編號，不能修改；填錯時請最高管理者修正");
  });

  it("還沒有車號時：可以先空著，空著是進場檢查中、不能被預約，同廠區不能重複", () => {
    expect(liftCodeHint(null)).toBe("進場檢查完的編號，可以先空著；空著時是進場檢查中，不能被預約。同一廠區內不能重複");
  });

  it("已經有車號時：不能清空，換廠區時才會清空", () => {
    expect(liftCodeHint("A-01")).toBe("進場檢查完的編號，同一廠區內不能重複；不能清空，換廠區時才會清空");
  });

  it("已除役的車：出廠序號和車號的說明都寫不能修改，不提修正、換廠區或填上車號", () => {
    expect(serialNumberHint("retired")).toBe("車子出廠就有的編號；已除役的車不能修改");
    expect(LIFT_CODE_RETIRED_HINT).toBe("進場檢查完的編號；已除役的車不能修改");
  });

  it("補登的日期：開始日不限，每段最多 14 天", () => {
    expect(RESERVE_DATES_HINT).toBe("開始日不限，可以補登過去；每段最多 14 天，更長請分兩段");
  });

  it("要處理的日子：可以只選幾天，只處理中間幾天時前後拆成兩段", () => {
    expect(MANAGE_DAYS_HINT).toBe("預設處理整段，可以只選其中連續的幾天；只處理中間幾天時，前後會拆成兩段");
  });

  it("改派到另一台車：只列出那幾天都空著的車，可以是別的廠區，改派後通知預約人", () => {
    expect(REASSIGN_LIFT_HINT).toBe("只列出那幾天都空著的車，可以是別的廠區；改派後會通知預約人");
  });

  it("圖示帶有欄位名稱的無障礙標籤", () => {
    const html = renderToStaticMarkup(createElement(FieldHint, { label: "要處理的日子", text: MANAGE_DAYS_HINT }));
    expect(html).toContain('aria-label="要處理的日子說明"');
  });
});
