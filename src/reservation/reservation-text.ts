// 預約文字：平台帶進聊天室的固定格式文字，例如「預約自走車 北部廠區 19827 2026/12/22–2026/12/24」（廠區＋出廠序號）。
// 產生和解析放在一起，平台和 LINE 轉接層的格式才不會不一致。不依賴 store，畫面也能用。

import { isDateString } from "@/lib/taipei-time";
import { liftSerialLabel, type DateRange, type LiftStatus } from "./types";

const PREFIX = "預約自走車";

/** 結尾的日期：一天，或用連接號連起來的開始日和結束日 */
const DATES = /(\d{4}\/\d{1,2}\/\d{1,2})(?:\s*[-–—~～]\s*(\d{4}\/\d{1,2}\/\d{1,2}))?$/;

/**
 * 結尾像日期、但不是看得懂的格式：少了年份「12/24」、結束日只寫日「12/22–24」、「2026-12-24」、「12月24日」。
 * 寧可多認一些：漏掉的會被當成前一筆預約的備註，直接把前一台車訂下來
 */
const LOOKS_LIKE_DATE = /(?:\d\/\d+(?:\s*[-–—~]\s*\d+)?|\d{4}-\d{1,2}-\d{1,2}|\d\s*月\s*\d{1,2}\s*[日號]?(?:\s*[-–—~]\s*\d{1,2}\s*[日號]?)?)$/;

/** 日期後面的星期和標點，例如「（四）」「。」 */
const AFTER_DATE = /(?:\s|[。.,、!;]|\((?:週|星期)?[一二三四五六日]\))+$/;

/** 先把全形的數字、斜線和括號轉成半形，再去掉星期和標點 */
function looksLikeDate(text: string): boolean {
  return LOOKS_LIKE_DATE.test(text.normalize("NFKC").replace(AFTER_DATE, ""));
}

/** 解析的結果；label 是還沒比對的「廠區＋出廠序號」，range 是 null 時表示結尾像日期但看不懂 */
export type ReservationText = { endsWithDate: false } | { endsWithDate: true; label: string; range: DateRange | null };

/** 產生預約文字；只預約一天時只寫一個日期 */
export function formatReservationText(lift: { siteName: string; serialNumber: string }, range: DateRange): string {
  const date = (d: string) => d.replaceAll("-", "/");
  const dates = range.from === range.to ? date(range.from) : `${date(range.from)}–${date(range.to)}`;
  return `${PREFIX} ${liftSerialLabel(lift.siteName, lift.serialNumber)} ${dates}`;
}

/**
 * 讀出預約文字；開頭不是「預約自走車」時是 null。
 * 廠區名稱和出廠序號本身可能含有空白，所以只取出結尾的日期，中間整段留給 findLiftByLabel 比對。
 * 只看格式：能不能預約這段日期由規則模組檢查。
 */
export function readReservationText(raw: string): ReservationText | null {
  const text = raw.trim();
  if (!text.startsWith(PREFIX)) return null;
  const rest = text.slice(PREFIX.length);
  const match = DATES.exec(rest);
  if (!match) return looksLikeDate(rest) ? { endsWithDate: true, label: rest.trim(), range: null } : { endsWithDate: false };
  const range = { from: toDateString(match[1]), to: toDateString(match[2] ?? match[1]) };
  return {
    endsWithDate: true,
    label: rest.slice(0, match.index).trim(),
    range: isDateString(range.from) && isDateString(range.to) ? range : null,
  };
}

/** 「2026/1/2」轉成「2026-01-02」 */
function toDateString(date: string): string {
  return date.split("/").map((part) => part.padStart(2, "0")).join("-");
}

/**
 * 「廠區＋出廠序號」和 label 完全相同、未除役、有車號的自走車；沒有，或不只一台時是 null。
 * 已除役和進場檢查中（沒有車號）的車不比對；同廠區未除役的出廠序號不重複，所以只有廠區名稱和序號含有空白、拼起來剛好相同時才會不只一台。
 * 上線前帶車號的舊文字照常比對，對不到就是 null
 */
export function findLiftByLabel<T extends { siteName: string; serialNumber: string; code: string | null; status: LiftStatus }>(
  lifts: readonly T[],
  label: string,
): T | null {
  const found = lifts.filter((l) => l.status !== "retired" && l.code !== null && liftSerialLabel(l.siteName, l.serialNumber) === label);
  return found.length === 1 ? found[0] : null;
}
