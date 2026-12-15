import type { Role } from "@/reservation/types";
import { USER_ROLE } from "../../user-status";

/** 選了新角色後跳出的確認框（傳給 modal.confirm）；按取消和按 Esc 都會呼叫 onCancel */
export type RoleChangeConfirm = {
  title: string;
  content: string;
  okText: string;
  cancelText: string;
  onOk: () => void;
  onCancel: () => void;
};

/** 確認框按下確定或取消後要做的事 */
export type RoleChangeHandlers = {
  /** 清掉那一列的待確認角色，選單回到目前的角色 */
  clearPending: () => void;
  /** 顯示取消的提示 */
  notifyCancelled: (message: string) => void;
  /** 送出新角色 */
  submit: () => void;
};

/** 在確認框按取消或 Esc 時的提示（#60） */
const ROLE_CHANGE_CANCELLED_MESSAGE = "沒有調整角色";

const ROLE_POWER: Record<Role, string> = {
  user: "就不能再管理任何資料",
  manager: "就能管理自走車、預約，以及角色為使用者的人",
  super_manager: "就能處理所有人、調整其他人的角色",
};

/** 把 user 的角色改成 to 之前的確認框；角色沒變時不用確認也不送出，回傳 null */
export function roleChangeConfirm(
  user: { name: string; role: Role },
  to: Role,
  handlers: RoleChangeHandlers,
): RoleChangeConfirm | null {
  if (user.role === to) return null;
  return {
    title: `把 ${user.name} 從 ${USER_ROLE[user.role].label} 改成 ${USER_ROLE[to].label}？`,
    content: `改成${USER_ROLE[to].label}後，他在平台上${ROLE_POWER[to]}。`,
    okText: "確定調整",
    cancelText: "取消",
    onOk: () => {
      handlers.clearPending();
      handlers.submit();
    },
    onCancel: () => {
      handlers.clearPending();
      handlers.notifyCancelled(ROLE_CHANGE_CANCELLED_MESSAGE);
    },
  };
}

/**
 * 角色欄的選單要顯示哪個角色：選了新角色、還沒確認時顯示新角色並標示待確認，
 * 這樣確認框開著時看得出那一列要改成什麼（#60）。
 */
export function roleCellView(role: Role, pendingRole: Role | null): { value: Role; pending: boolean } {
  if (pendingRole === null || pendingRole === role) return { value: role, pending: false };
  return { value: pendingRole, pending: true };
}
