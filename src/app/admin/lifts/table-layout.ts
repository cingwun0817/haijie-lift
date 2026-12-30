/**
 * 自走車表格每一欄的寬度（含左右各 16px 的儲存格留白），由左到右。
 * 加總要放得下 1440px 寬的內容區（#220）；名稱或描述、備註放不下時截斷，滑過時顯示全文。
 * 備註是彈性欄：表格不給它寬度，這裡是它的最小寬度；螢幕更寬時，多出來的寬度給它。
 */
export const LIFT_COLUMN_WIDTH = {
  // 「廠區＋出廠序號」和車號灰字（或「進場檢查中」）放在同一欄（#265）
  label: 280,
  name: 180,
  status: 140,
  note: 150,
  // 放得下「編輯」「換廠區」「狀態」三個按鈕
  actions: 270,
} as const;

/** 表格的橫向捲動寬度：內容區比這窄時才要左右捲動 */
export const LIFT_TABLE_SCROLL_X = Object.values(LIFT_COLUMN_WIDTH).reduce((a, b) => a + b, 0);
