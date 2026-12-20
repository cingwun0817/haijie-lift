/** 後台外框的尺寸（大螢幕）：側邊欄寬度、內容區左右留白；admin-shell 和計算表格寬度的地方共用 */
export const SIDER_WIDTH = 232;
export const DESKTOP_CONTENT_PADDING_X = 32;
/** Windows 等系統的直向捲軸會佔掉的寬度，算表格放不放得下時要扣掉 */
export const SCROLLBAR_WIDTH = 17;

/** 視窗寬度 viewport 時，大螢幕的內容區實際能放表格的寬度 */
export function desktopContentWidth(viewport: number): number {
  return viewport - SCROLLBAR_WIDTH - SIDER_WIDTH - DESKTOP_CONTENT_PADDING_X * 2;
}
