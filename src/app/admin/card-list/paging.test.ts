// 後台列表共用的分頁：表格和手機的卡片清單用同一個頁碼，每頁 20 筆。
import { describe, expect, it } from "vitest";
import { clampPage, itemsOnPage } from "./paging";

describe("列表的分頁", () => {
  const items = Array.from({ length: 45 }, (_, i) => i + 1);

  it("每頁 20 筆，第 3 頁是剩下的 5 筆", () => {
    expect(itemsOnPage(items, 1)).toEqual(items.slice(0, 20));
    expect(itemsOnPage(items, 3)).toEqual([41, 42, 43, 44, 45]);
  });

  it("剛好滿頁時不會多出一頁空白", () => {
    expect(itemsOnPage(items.slice(0, 40), 3)).toEqual(items.slice(20, 40));
  });

  it("頁碼超過最後一頁時（例如資料變少了）顯示最後一頁", () => {
    expect(itemsOnPage(items, 9)).toEqual([41, 42, 43, 44, 45]);
    expect(itemsOnPage([], 2)).toEqual([]);
  });

  it("頁碼換算成實際存在的頁：超過時是最後一頁，沒有資料時是第 1 頁", () => {
    expect(clampPage(2, 45)).toBe(2);
    expect(clampPage(9, 45)).toBe(3);
    expect(clampPage(2, 0)).toBe(1);
  });
});
