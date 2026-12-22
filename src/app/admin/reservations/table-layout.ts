/**
 * 預約管理表格每一欄的寬度（含左右各 16px 的儲存格留白），由左到右；這裡的順序就是表格欄位的順序。
 * 加總要放得下 1440px 寬的內容區（#193）。表格有固定欄，欄位不會被內容撐寬，放不下的內容要能換行或截斷。
 * 備註是彈性欄：表格不給它寬度，這裡是它的最小寬度；螢幕更寬時，多出來的寬度給它。
 */
export const RESERVATION_COLUMN_WIDTH = {
  // 一行放得下今年的一段日期，例如「12/24（四）–12/25（五）」；更長的在兩個日期之間換行
  date: 208,
  activeDays: 90,
  lift: 176,
  userName: 100,
  // 一行放得下今年的時間；加了年份時在日期和時間之間換行
  createdAt: 120,
  note: 160,
  status: 150,
  // 放得下「取消／改派」按鈕
  actions: 120,
} as const;

export type ReservationColumnKey = keyof typeof RESERVATION_COLUMN_WIDTH;

/** 表格的欄位，由左到右；表格照這個順序排欄位 */
export const RESERVATION_TABLE_COLUMNS = Object.keys(RESERVATION_COLUMN_WIDTH) as ReservationColumnKey[];

/** 表格的橫向捲動寬度：內容區比這窄時才要左右捲動 */
export const RESERVATION_TABLE_SCROLL_X = Object.values(RESERVATION_COLUMN_WIDTH).reduce((a, b) => a + b, 0);
