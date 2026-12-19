// 後台列表共用的分頁：表格和手機的卡片清單共用同一個頁碼。純函式。

/** 列表每頁幾筆；表格和卡片清單共用 */
export const LIST_PAGE_SIZE = 20;

/** 把頁碼換算成實際存在的頁：超過最後一頁時（例如資料變少了）是最後一頁，沒有資料時是第 1 頁 */
export function clampPage(page: number, total: number): number {
  const last = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));
  return Math.min(Math.max(1, page), last);
}

/** 卡片清單某一頁的資料；頁碼超過最後一頁時顯示最後一頁 */
export function itemsOnPage<T>(items: T[], page: number): T[] {
  const p = clampPage(page, items.length);
  return items.slice((p - 1) * LIST_PAGE_SIZE, p * LIST_PAGE_SIZE);
}
