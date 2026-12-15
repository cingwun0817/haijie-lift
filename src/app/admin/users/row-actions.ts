import type { User } from "@/reservation/types";

/**
 * 一列操作的位置，由左到右。啟用和停用之間固定隔著編輯和分隔線，兩個按鈕不會相鄰，
 * 避免要按啟用時誤按到停用（#58）。
 */
export type RowActionSlot = "activate" | "edit" | "divider" | "disable";

export type RowActionUser = Pick<User, "name" | "status"> & { canManage: boolean; isSelf: boolean };

/** 按下停用後跳出的確認框 */
export type DisableConfirm = { title: string; description: string; okText: string; danger: true };

export type UserRowActions = { slots: RowActionSlot[]; disableConfirm: DisableConfirm | null };

/** 使用者頁一列有哪些操作、怎麼排，以及停用前的確認內容 */
export function userRowActions(user: RowActionUser): UserRowActions {
  if (!user.canManage) return { slots: [], disableConfirm: null };
  const canActivate = user.status !== "active";
  // 已停用的不用再停用；不能停用自己
  const canDisable = user.status !== "disabled" && !user.isSelf;
  const slots: RowActionSlot[] = [];
  if (canActivate) slots.push("activate");
  slots.push("edit");
  if (canDisable) slots.push("divider", "disable");
  return {
    slots,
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
