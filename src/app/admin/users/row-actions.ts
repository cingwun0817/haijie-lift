import type { User } from "@/reservation/types";

/**
 * 一列操作的位置，由左到右；"divider" 是停用前面的分隔線。啟用和停用之間固定隔著編輯和分隔線，
 * 兩個按鈕不會相鄰，避免要按啟用時誤按到停用（#58）。
 */
export type RowActionSlot = "activate" | "edit" | "divider" | "disable";

/** 不能處理的人的說明；電腦版是「無法處理」的提示，手機是「⋯」選單裡唯一的一行 */
export const CANNOT_MANAGE_HINT = "管理者只能處理角色為使用者的人";

export type RowActionUser = Pick<User, "name" | "status"> & { canManage: boolean; isSelf: boolean };

/** 按下啟用（已停用的人是重新啟用）後跳出的確認框 */
export type ActivateConfirm = { label: string; title: string; description: string; okText: string };

/** 按下停用後跳出的確認框；確認按鈕是危險樣式 */
export type DisableConfirm = { title: string; description: string; okText: string; danger: true };

export type UserRowActions = {
  slots: RowActionSlot[];
  activateConfirm: ActivateConfirm | null;
  disableConfirm: DisableConfirm | null;
};

function activateConfirm(user: RowActionUser): ActivateConfirm {
  if (user.status === "disabled") {
    return {
      label: "重新啟用",
      title: `重新啟用 ${user.name}？`,
      description: "重新啟用後他就能再預約，系統會推播通知他；停用時取消的預約不會恢復。",
      okText: "啟用",
    };
  }
  return {
    label: "啟用",
    title: `啟用 ${user.name}？`,
    description: "啟用後他就能預約，系統會推播通知他。",
    okText: "啟用",
  };
}

/** 使用者頁一列有哪些操作、怎麼排，以及啟用、停用前的確認內容 */
export function userRowActions(user: RowActionUser): UserRowActions {
  if (!user.canManage) return { slots: [], activateConfirm: null, disableConfirm: null };
  const canActivate = user.status !== "active";
  // 已停用的不用再停用；不能停用自己
  const canDisable = user.status !== "disabled" && !user.isSelf;
  const slots: RowActionSlot[] = [];
  if (canActivate) slots.push("activate");
  slots.push("edit");
  if (canDisable) slots.push("divider", "disable");
  return {
    slots,
    activateConfirm: canActivate ? activateConfirm(user) : null,
    disableConfirm: canDisable
      ? {
          title: `停用 ${user.name}？`,
          description: "停用後他不能預約，今天以後的預約會全部取消，不會推播通知他。",
          okText: "停用",
          danger: true,
        }
      : null,
  };
}

/** 手機「⋯」選單的一項（antd Menu 的 items）；"hint" 是不能處理的人的說明，不能按 */
export type UserMenuItem =
  | { key: Exclude<RowActionSlot, "divider">; label: string; danger?: true }
  | { key: "divider"; type: "divider" }
  | { key: "hint"; label: string; disabled: true };

/** 手機卡片「⋯」選單的項目，跟電腦版的按鈕同樣的規則和順序 */
export function userMenuItems(user: RowActionUser): UserMenuItem[] {
  if (!user.canManage) return [{ key: "hint", label: CANNOT_MANAGE_HINT, disabled: true }];
  const { slots, activateConfirm } = userRowActions(user);
  return slots.map((slot): UserMenuItem => {
    switch (slot) {
      case "activate":
        return { key: slot, label: activateConfirm?.label ?? "啟用" };
      case "edit":
        return { key: slot, label: "編輯" };
      case "divider":
        return { key: slot, type: "divider" };
      case "disable":
        return { key: slot, label: "停用", danger: true };
    }
  });
}
