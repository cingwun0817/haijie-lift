import { isReserveDateDisabled } from "./admin/reservations/reservation-rows";
import type { DateRange } from "@/reservation/types";

/** 記住這台裝置上次選的廠區的 cookie；伺服器讀得到，打開頁面就直接帶出那個廠區 */
export const SITE_COOKIE = "haijie_site";

/** 選廠區時寫進瀏覽器的 cookie，保留一年 */
export function siteCookie(siteId: number): string {
  return `${SITE_COOKIE}=${siteId}; path=/; max-age=${365 * 24 * 60 * 60}; samesite=lax`;
}

/**
 * 使用者選日期時，某一天能不能點。other 是另一端（見 reserveOtherEnd），null 是還不知道。
 * - 今天以前都不能點；兩端相差最多 13 天（一段最長 14 天）。
 * - 開始日最遠到 startWindow.to；超過的日子只能當結束日，所以要有合格的開始日在它前面。
 */
export function isUserDateDisabled(date: string, other: string | null, startWindow: DateRange): boolean {
  if (date < startWindow.from) return true;
  if (date > startWindow.to && (other === null || other > startWindow.to)) return true;
  return isReserveDateDisabled(date, other);
}
