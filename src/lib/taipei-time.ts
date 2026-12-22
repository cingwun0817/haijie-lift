// 系統的時區固定為 Asia/Taipei（UTC+8，沒有夏令時間）。
// 不用 Intl：伺服器和瀏覽器的 ICU 版本不同時，格式化結果可能有細微差異，造成 hydration mismatch。

const OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const pad = (n: number) => String(n).padStart(2, "0");

/** 以台灣時間的各欄位讀取 */
function parts(at: Date | string | number) {
  const d = new Date(new Date(at).getTime() + OFFSET_MS);
  return {
    y: d.getUTCFullYear(),
    m: pad(d.getUTCMonth() + 1),
    d: pad(d.getUTCDate()),
    hh: pad(d.getUTCHours()),
    mm: pad(d.getUTCMinutes()),
    ss: pad(d.getUTCSeconds()),
  };
}

/** 台灣時間的日期（YYYY-MM-DD） */
export function taipeiDate(at: Date | string | number): string {
  const p = parts(at);
  return `${p.y}-${p.m}-${p.d}`;
}

/** 是否為存在的日期，格式必須是 YYYY-MM-DD */
export function isDateString(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/** 月份字串（YYYY-MM）是否合法 */
export function isMonthString(s: string): boolean {
  return /^\d{4}-\d{2}$/.test(s) && isDateString(`${s}-01`);
}

/** 台灣時間的月份（YYYY-MM） */
export function taipeiMonth(at: Date | string | number): string {
  return taipeiDate(at).slice(0, 7);
}

/** 日期（YYYY-MM-DD）加上天數 */
export function addDaysToDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** 日期（YYYY-MM-DD）加上月數；目標月份沒有那一天時取月底，例如 5/31 往前 3 個月是 2/28 */
export function addMonthsToDate(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, lastDay));
  return first.toISOString().slice(0, 10);
}

/** 上個月（YYYY-MM）；1 月的上個月是去年 12 月 */
export function previousMonth(month: string): string {
  return addMonthsToDate(`${month}-01`, -1).slice(0, 7);
}

/** 月份（YYYY-MM）的年月，例如 2026 年 11 月 */
export function formatMonthLabel(month: string): string {
  const [y, m] = month.split("-");
  return `${y} 年 ${Number(m)} 月`;
}

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

/** 日期（YYYY-MM-DD）的月日，例如 12/14 */
export function formatMonthDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

/** 日期（YYYY-MM-DD）是星期幾，例如 一；日 和 六 是週末 */
export function weekdayOf(date: string): string {
  return WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

/** 日期（YYYY-MM-DD）的簡短顯示，例如 12/14（一） */
export function formatDateLabel(date: string): string {
  return `${formatMonthDay(date)}（${weekdayOf(date)}）`;
}

/** 例如 2026/12/13 09:05 */
export function formatTaipeiDateTime(at: Date | string | number): string {
  const p = parts(at);
  return `${p.y}/${p.m}/${p.d} ${p.hh}:${p.mm}`;
}

/**
 * 列表用的簡短日期時間，例如 12/13 09:05；不是 today（台灣時間的 YYYY-MM-DD）那一年的，加上年份，例如 2025/12/31 23:10
 */
export function formatTaipeiShortDateTime(at: Date | string | number, today: string): string {
  const p = parts(at);
  const monthDayTime = `${p.m}/${p.d} ${p.hh}:${p.mm}`;
  return String(p.y) === today.slice(0, 4) ? monthDayTime : `${p.y}/${monthDayTime}`;
}

/** 匯出用，到秒，例如 2026-12-15 14:03:22 */
export function formatTaipeiDateTimeSeconds(at: Date | string | number): string {
  const p = parts(at);
  return `${p.y}-${p.m}-${p.d} ${p.hh}:${p.mm}:${p.ss}`;
}

/** 例如 09:05 */
export function formatTaipeiTime(at: Date | string | number): string {
  const p = parts(at);
  return `${p.hh}:${p.mm}`;
}

/** 台灣時間某一天（YYYY-MM-DD）的 0 點 */
export function taipeiDayStart(date: string): Date {
  return new Date(`${date}T00:00:00+08:00`);
}

/** 台灣時區的 ISO 8601，到秒，例如 2026-12-16T11:40:00+08:00 */
export function taipeiIsoString(at: Date | string | number): string {
  const p = parts(at);
  return `${p.y}-${p.m}-${p.d}T${p.hh}:${p.mm}:${p.ss}+08:00`;
}

/** 一段日期的說明，例如「12/20（六）」或「12/20（六）–12/25（四）」 */
export function formatRangeLabel(range: { from: string; to: string }): string {
  return range.from === range.to ? formatDateLabel(range.from) : `${formatDateLabel(range.from)}–${formatDateLabel(range.to)}`;
}

/** 列表用的一段日期，寫法和 formatRangeLabel 相同；不是 today（台灣時間的 YYYY-MM-DD）那一年的日子加上年份，例如「12/30（三）–2027/1/2（六）」 */
export function formatShortRangeLabel(range: { from: string; to: string }, today: string): string {
  const label = (date: string) => (date.slice(0, 4) === today.slice(0, 4) ? formatDateLabel(date) : `${date.slice(0, 4)}/${formatDateLabel(date)}`);
  return range.from === range.to ? label(range.from) : `${label(range.from)}–${label(range.to)}`;
}

/** 一串日期的說明：連續的日子合成一段，例如「12/14（日）–12/16（二）、12/20（六）」 */
export function formatDatesLabel(dates: readonly string[]): string {
  const sorted = [...new Set(dates)].sort();
  const ranges: { from: string; to: string }[] = [];
  for (const date of sorted) {
    const last = ranges[ranges.length - 1];
    if (last && addDaysToDate(last.to, 1) === date) last.to = date;
    else ranges.push({ from: date, to: date });
  }
  return ranges.map(formatRangeLabel).join("、");
}
