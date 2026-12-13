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
  };
}

/** 台灣時間的日期（YYYY-MM-DD） */
export function taipeiDate(at: Date | string | number): string {
  const p = parts(at);
  return `${p.y}-${p.m}-${p.d}`;
}

/** 日期（YYYY-MM-DD）加上天數 */
export function addDaysToDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** 例如 2026/12/13 09:05 */
export function formatTaipeiDateTime(at: Date | string | number): string {
  const p = parts(at);
  return `${p.y}/${p.m}/${p.d} ${p.hh}:${p.mm}`;
}

/** 例如 09:05 */
export function formatTaipeiTime(at: Date | string | number): string {
  const p = parts(at);
  return `${p.hh}:${p.mm}`;
}
