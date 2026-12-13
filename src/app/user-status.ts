import type { UserStatus } from "@/reservation/types";

/** 使用者狀態在畫面上的名稱和標籤顏色；後台和開發模式的模擬器共用。 */
export const USER_STATUS: Record<UserStatus, { label: string; color: string }> = {
  pending: { label: "待啟用", color: "warning" },
  active: { label: "已啟用", color: "success" },
  disabled: { label: "已停用", color: "default" },
};

/** 列表和篩選的順序：待啟用排最前面 */
export const USER_STATUS_ORDER: UserStatus[] = ["pending", "active", "disabled"];
