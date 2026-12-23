import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FieldHint } from "./field-hint";
import { LIFT_CODE_RETIRED_HINT, liftCodeHint, RESERVE_DATES_HINT, REASSIGN_LIFT_HINT, MANAGE_DAYS_HINT, sameSerialPrompt, serialNumberHint } from "./field-hints";

describe("出廠序號重複的提示", () => {
  it("一台：寫出廠區和車號，問要不要儲存", () => {
    expect(sameSerialPrompt([{ siteName: "B 廠", code: "5" }])).toBe("B 廠 5 也是這個出廠序號，確定要儲存嗎？");
  });

  it("沒有車號的車顯示進場檢查中", () => {
    expect(sameSerialPrompt([{ siteName: "B 廠", code: null }])).toBe("B 廠 進場檢查中 也是這個出廠序號，確定要儲存嗎？");
  });

  it("好幾台時全部列出", () => {
    expect(
      sameSerialPrompt([
        { siteName: "A 廠", code: "3" },
        { siteName: "B 廠", code: "5" },
        { siteName: "B 廠", code: null },
      ]),
    ).toBe("A 廠 3、B 廠 5、B 廠 進場檢查中 也是這個出廠序號，確定要儲存嗎？");
  });
});

describe("欄位旁的 ⓘ 提示說明", () => {
  it("新增自走車的出廠序號：出廠就有、和未除役的車重複時要先確認", () => {
    expect(serialNumberHint("create")).toBe("車子出廠就有的編號；和未除役的車重複時，要先確認才能儲存");
  });

  it("編輯自走車的出廠序號：能修正的人看到只在填錯時修正，其他人看到請最高管理者修正", () => {
    expect(serialNumberHint("correct")).toBe("車子出廠就有的編號，只在填錯時修正；和其他未除役的車重複時，要先確認才能儲存");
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
    expect(MANAGE_DAYS_HINT).toBe("可以只選其中連續的幾天；只處理中間幾天時，前後會拆成兩段");
  });

  it("改派到另一台車：只列出那幾天都空著的車，可以是別的廠區", () => {
    expect(REASSIGN_LIFT_HINT).toBe("只列出那幾天都空著的車，可以是別的廠區");
  });

  it("圖示帶有欄位名稱的無障礙標籤", () => {
    const html = renderToStaticMarkup(createElement(FieldHint, { label: "要處理的日子", text: MANAGE_DAYS_HINT }));
    expect(html).toContain('aria-label="要處理的日子說明"');
  });
});
