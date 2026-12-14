import type { Role, UserStatus } from "@/reservation/types";

/** 使用者狀態在畫面上的名稱和標籤顏色；後台和開發模式的模擬器共用。 */
export const USER_STATUS: Record<UserStatus, { label: string; color: string }> = {
  pending: { label: "待啟用", color: "warning" },
  active: { label: "已啟用", color: "success" },
  disabled: { label: "已停用", color: "default" },
};

/** 列表和篩選的順序：待啟用排最前面 */
export const USER_STATUS_ORDER: UserStatus[] = ["pending", "active", "disabled"];

/** 角色在畫面上的名稱和標籤顏色 */
export const USER_ROLE: Record<Role, { label: string; color: string }> = {
  user: { label: "使用者", color: "default" },
  manager: { label: "管理者", color: "blue" },
  super_manager: { label: "最高管理者", color: "purple" },
};
