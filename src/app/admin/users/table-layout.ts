import { formatTaipeiDateTime } from "@/lib/taipei-time";
import type { User } from "@/reservation/types";

/**
 * 使用者表格每一欄的寬度（含左右各 16px 的儲存格留白），由左到右。
 * 加總要放得下 1440px 寬的內容區（#147），LINE 綁定和加入時間不放在表格，改成滑過名字時顯示、也在編輯對話框裡。
 * 備註是彈性欄：表格不給它寬度，這裡是它的最小寬度；螢幕更寬時，多出來的寬度給它。
 */
export const USER_COLUMN_WIDTH = {
  name: 104,
  status: 90,
  // 角色下拉選單寬 116px；「待確認」放不下時換到下一行
  role: 152,
  // 放得下最長的 +886 國際格式（13 碼）加複製圖示
  phone: 156,
  trade: 90,
  reservationDays: 100,
  note: 120,
  // 放得下「重新啟用」「編輯」「停用」三個按鈕（見 users-table 的 RowActions）
  actions: 312,
} as const;

export type UserColumnKey = keyof typeof USER_COLUMN_WIDTH;

/** 表格的欄位，由左到右 */
export const USER_TABLE_COLUMNS = Object.keys(USER_COLUMN_WIDTH) as UserColumnKey[];

/** 表格的橫向捲動寬度：內容區比這窄時才要左右捲動 */
export const USER_TABLE_SCROLL_X = Object.values(USER_COLUMN_WIDTH).reduce((a, b) => a + b, 0);

/** 不放在表格裡的資料，滑過名字時顯示 */
export function userDetails(user: Pick<User, "lineUserId" | "createdAt">): { label: string; value: string }[] {
  return [
    { label: "LINE user ID", value: user.lineUserId },
    { label: "加入時間", value: formatTaipeiDateTime(user.createdAt) },
  ];
}
