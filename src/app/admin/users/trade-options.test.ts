// 平台人員編輯的工種下拉選單（#71）
import { describe, expect, it } from "vitest";
import { TRADE_OPTIONS } from "./trade-options";

describe("編輯人員的工種選項", () => {
  it("依序是隔間組裝、方管、灌漿、批土、工務，工務排在最後", () => {
    expect(TRADE_OPTIONS).toEqual([
      { value: "partition", label: "隔間組裝" },
      { value: "square_tube", label: "方管" },
      { value: "grouting", label: "灌漿" },
      { value: "putty", label: "批土" },
      { value: "public_works", label: "工務" },
    ]);
  });
});
