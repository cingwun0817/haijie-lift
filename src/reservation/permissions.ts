// 權限規則：docs/spec.md 的「2.1 權限表」。純函式，不讀資料庫；
// 呼叫端要先讀出操作者「目前」的角色和狀態（每次請求重新讀，不依賴登入當下的資料）。

import type { ActorRole, Channel, Role, User, UserStatus } from "./types";

/**
 * 權限判斷的對象：操作者的角色、狀態與操作管道。
 * 系統管理員沒有狀態（不是使用者），userId 也是 null。
 */
export type Operator = {
  role: ActorRole;
  channel: Channel;
  /** 使用者的狀態；系統管理員是 null */
  status: UserStatus | null;
  /** 使用者的 id；系統管理員是 null */
  userId: number | null;
};

/** 權限表裡平台上的功能 */
export type Permission =
  /** 平台：可預約的自走車、我的預約（今天以後） */
  | "platform.view"
  /** 平台：車況表與補登／取消／改派、自走車、人員、報修、預約列表與操作紀錄 */
  | "platform.manage"
  /** 平台：廠區清單維護 */
  | "sites.manage"
  /** 平台：調整其他人的角色 */
  | "roles.assign"
  /** 平台：修正自走車的出廠序號 */
  | "lifts.correct_serial";

const RANK: Record<ActorRole, number> = { user: 0, manager: 1, super_manager: 2, system_admin: 2 };

/**
 * 實際套用的角色：聊天室裡一律套用使用者規則，管理權限只在平台上有效；
 * 平台上只有已啟用的人才有角色帶來的權限（系統管理員沒有狀態，一律有效）。
 */
export function effectiveRole(op: Operator): ActorRole {
  if (op.role === "system_admin") return op.channel === "platform" ? "system_admin" : "user";
  if (op.channel === "chat") return "user";
  return op.role;
}

/** 能不能使用平台：系統管理員，或已啟用的使用者（任何角色） */
export function canUsePlatform(op: Operator): boolean {
  if (op.channel !== "platform") return false;
  return op.role === "system_admin" || op.status === "active";
}

export function can(op: Operator, permission: Permission): boolean {
  if (!canUsePlatform(op)) return false;
  const rank = RANK[effectiveRole(op)];
  switch (permission) {
    case "platform.view":
      return true;
    case "platform.manage":
      return rank >= RANK.manager;
    case "sites.manage":
    case "roles.assign":
    case "lifts.correct_serial":
      return rank >= RANK.super_manager;
  }
}

/**
 * 能不能啟用、停用、編輯這位使用者：管理者只能處理角色為「使用者」的人；
 * 最高管理者和系統管理員可以處理所有人。
 */
export function canManageUser(op: Operator, target: Pick<User, "role">): boolean {
  if (!can(op, "platform.manage")) return false;
  if (RANK[effectiveRole(op)] >= RANK.super_manager) return true;
  return target.role === "user";
}

/** 能不能調整這位使用者的角色：最高管理者和系統管理員可以，但不能改自己的角色 */
export function canAssignRole(op: Operator, target: Pick<User, "id">): boolean {
  if (!can(op, "roles.assign")) return false;
  return op.userId !== target.id;
}

export function isRole(value: unknown): value is Role {
  return value === "user" || value === "manager" || value === "super_manager";
}
