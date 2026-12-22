// 後台選單「未充電違規」旁的數字、提示文字和連結。純函式，不讀資料庫。

import { UNCHARGED_MONTHLY_LIMIT, type OutstandingFineCounts } from "@/reservation/types";

export const UNCHARGED_PATH = "/admin/uncharged";

export type UnchargedNav = {
  /** 兩個月的人數相加；0 時選單不顯示數字 */
  people: number;
  /** 滑鼠提示和螢幕報讀的文字，只寫有人的月份，上個月在前；沒有人時是空字串 */
  text: string;
  /** 只有上個月有人時連到上個月，其他情況連到本月（不帶月份） */
  href: string;
};

export function unchargedNav({ lastMonth, thisMonth }: OutstandingFineCounts): UnchargedNav {
  const months = [lastMonth, thisMonth].filter((m) => m.people > 0);
  return {
    people: lastMonth.people + thisMonth.people,
    text:
      months.length > 0
        ? `達 ${UNCHARGED_MONTHLY_LIMIT} 次未收訖：${months.map((m) => `${Number(m.month.slice(5))} 月 ${m.people} 人`).join("、")}`
        : "",
    href: lastMonth.people > 0 && thisMonth.people === 0 ? `${UNCHARGED_PATH}?month=${lastMonth.month}` : UNCHARGED_PATH,
  };
}
