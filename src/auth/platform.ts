// 平台的存取判斷：由 session 和資料庫裡「目前」的使用者資料決定能不能進平台、能不能進管理頁。
// 每個請求都重新判斷，所以角色或狀態改變後，下一個請求就立刻生效。

import { can, type Operator } from "@/reservation/permissions";
import type { ReservationRules } from "@/reservation/rules";
import { ACTOR_ROLE_LABEL, type CommandContext, type User } from "@/reservation/types";
import type { PlatformSession } from "./session-token";

/** 不能使用平台的原因，各自有一頁說明 */
export type BlockedReason = "not_joined" | "pending" | "disabled";

export const BLOCKED_REASONS: readonly BlockedReason[] = ["not_joined", "pending", "disabled"];

/** 用 LINE Login 登入後，依系統裡的使用者決定：可以進平台，或要看哪一頁說明 */
export function lineLoginOutcome(user: Pick<User, "status"> | null): { ok: true } | { ok: false; reason: BlockedReason } {
  if (!user) return { ok: false, reason: "not_joined" };
  if (user.status === "pending") return { ok: false, reason: "pending" };
  if (user.status === "disabled") return { ok: false, reason: "disabled" };
  return { ok: true };
}

/** 登入者：平台上顯示的名字和角色，以及執行指令用的操作者 */
export type Viewer = {
  /** 畫面上顯示的名字：使用者的名字，或系統管理員的帳號 */
  displayName: string;
  roleLabel: string;
  operator: Operator;
  /** 給規則模組的指令情境（不含現在時間） */
  context: Pick<CommandContext, "actor" | "channel">;
};

export type PlatformAccess =
  | { kind: "anonymous" }
  | { kind: "blocked"; reason: BlockedReason }
  | { kind: "ok"; viewer: Viewer };

/** 依 session 和資料庫目前的資料判斷平台存取。session 是 null 或找不到使用者時，視為沒有登入或尚未加入。 */
export async function resolvePlatformAccess(rules: ReservationRules, session: PlatformSession | null): Promise<PlatformAccess> {
  if (!session) return { kind: "anonymous" };
  if (session.kind === "system_admin") {
    const context = { actor: { type: "admin", adminId: session.adminId }, channel: "platform" } as const;
    const operator = await rules.queries.operator(context);
    if (!operator) return { kind: "anonymous" };
    return {
      kind: "ok",
      viewer: { displayName: session.username, roleLabel: ACTOR_ROLE_LABEL.system_admin, operator, context },
    };
  }
  const user = await rules.queries.findUser(session.userId);
  // session 裡的使用者已經不存在（例如資料庫重建）：當作沒有登入
  if (!user) return { kind: "anonymous" };
  const outcome = lineLoginOutcome(user);
  if (!outcome.ok) return { kind: "blocked", reason: outcome.reason };
  const context = { actor: { type: "user", userId: user.id }, channel: "platform" } as const;
  const operator = await rules.queries.operator(context);
  if (!operator || !can(operator, "platform.view")) return { kind: "blocked", reason: "disabled" };
  return {
    kind: "ok",
    viewer: { displayName: user.name, roleLabel: ACTOR_ROLE_LABEL[user.role], operator, context },
  };
}

/** 能不能進管理頁面：管理者、最高管理者和系統管理員 */
export function canEnterAdmin(viewer: Viewer): boolean {
  return can(viewer.operator, "platform.manage");
}
