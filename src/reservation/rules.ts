import { UniqueViolationError, type Store } from "./store";
import type { AuditEntry, CommandContext, CommandResult, Lift, RuleError, User, UserStatus } from "./types";

function fail(error: RuleError): { ok: false; error: RuleError } {
  return { ok: false, error };
}

function liftCodeTaken(code: string): RuleError {
  return { code: "lift_code_taken", message: `自走車編號「${code}」已經存在` };
}

function invalid(message: string): RuleError {
  return { code: "invalid_input", message };
}

/** 名字的長度上限（以字元計，表情符號算一個字） */
export const USER_NAME_MAX_LENGTH = 50;

function validateUserName(raw: string): { ok: true; name: string } | { ok: false; error: RuleError } {
  const name = raw.trim();
  if (!name) return fail(invalid("名字不能空白"));
  if ([...name].length > USER_NAME_MAX_LENGTH) return fail(invalid(`名字最多 ${USER_NAME_MAX_LENGTH} 個字`));
  return { ok: true, name };
}

function lineUserTaken(): RuleError {
  return { code: "line_user_taken", message: "這個 LINE 帳號已經綁定一位使用者" };
}

function userNotFound(): RuleError {
  return { code: "user_not_found", message: "找不到這位使用者" };
}

function adminOnly(ctx: CommandContext): RuleError | null {
  return ctx.actor.type === "admin" ? null : { code: "forbidden", message: "只有管理者可以執行這個動作" };
}

export type RegisterUserInput = { lineUserId: string; name: string };
/** 管理者只能修改名字和備註；LINE 綁定不能修改 */
export type UpdateUserInput = { name: string; note: string };

export type CreateLiftInput = { code: string; name: string; note: string };
/** 只能修改名稱和備註；編號建立後不變 */
export type UpdateLiftInput = { name: string; note: string };

/**
 * 預約規則模組：封裝全部規則，介面分成「指令」與「查詢」兩類。
 * 指令都帶上 CommandContext（操作者與現在時間），並在同一個交易中寫入操作紀錄。
 */
export function createReservationRules(store: Store) {
  const commands = {
    async createLift(ctx: CommandContext, raw: CreateLiftInput): Promise<CommandResult<Lift>> {
      const input = { code: raw.code.trim(), name: raw.name.trim(), note: raw.note.trim() };
      if (!input.code) return fail(invalid("自走車編號不能空白"));
      if (!input.name) return fail(invalid("自走車名稱不能空白"));
      // 先查一次給出清楚的原因；並發時仍由儲存的唯一性約束把關
      if (await store.lifts.findByCode(input.code)) return fail(liftCodeTaken(input.code));
      try {
        const lift = await store.transaction(async (tx) => {
          const lift = await tx.lifts.insert({ ...input, status: "available" });
          await tx.auditLog.append({
            occurredAt: ctx.now,
            actor: ctx.actor,
            action: "lift.created",
            target: { type: "lift", id: lift.id },
            summary: { code: lift.code, name: lift.name, note: lift.note },
          });
          return lift;
        });
        return { ok: true, value: lift, notifications: [] };
      } catch (err) {
        if (err instanceof UniqueViolationError) return fail(liftCodeTaken(input.code));
        throw err;
      }
    },

    async updateLift(
      ctx: CommandContext,
      liftId: number,
      raw: UpdateLiftInput,
    ): Promise<CommandResult<Lift>> {
      const input = { name: raw.name.trim(), note: raw.note.trim() };
      if (!input.name) return fail(invalid("自走車名稱不能空白"));
      const lift = await store.transaction(async (tx) => {
        const before = await tx.lifts.findById(liftId);
        if (!before) return null;
        const after = await tx.lifts.update(liftId, { name: input.name, note: input.note });
        if (!after) return null;
        await tx.auditLog.append({
          occurredAt: ctx.now,
          actor: ctx.actor,
          action: "lift.updated",
          target: { type: "lift", id: liftId },
          summary: {
            code: before.code,
            before: { name: before.name, note: before.note },
            after: { name: after.name, note: after.note },
          },
        });
        return after;
      });
      if (!lift) return fail({ code: "lift_not_found", message: "找不到這台自走車" });
      return { ok: true, value: lift, notifications: [] };
    },
  };

  const userCommands = {
    /**
     * 使用者首次加入時留下名字：建立待啟用的使用者並綁定 LINE user ID。
     * 這時使用者還不存在，所以只帶現在時間；操作紀錄的操作者是新建立的使用者本人。
     */
    async registerUser(ctx: { now: Date }, raw: RegisterUserInput): Promise<CommandResult<User>> {
      const lineUserId = raw.lineUserId.trim();
      if (!lineUserId) return fail(invalid("LINE user ID 不能空白"));
      const name = validateUserName(raw.name);
      if (!name.ok) return name;
      if (await store.users.findByLineUserId(lineUserId)) return fail(lineUserTaken());
      try {
        const user = await store.transaction(async (tx) => {
          const user = await tx.users.insert({
            lineUserId,
            name: name.name,
            status: "pending",
            note: "",
            createdAt: ctx.now,
          });
          await tx.auditLog.append({
            occurredAt: ctx.now,
            actor: { type: "user", userId: user.id },
            action: "user.registered",
            target: { type: "user", id: user.id },
            summary: { name: user.name },
          });
          return user;
        });
        return { ok: true, value: user, notifications: [] };
      } catch (err) {
        if (err instanceof UniqueViolationError) return fail(lineUserTaken());
        throw err;
      }
    },
  };

  const adminUserCommands = {
    /** 管理者啟用使用者；產生一則給他本人的通知。 */
    async activateUser(ctx: CommandContext, userId: number): Promise<CommandResult<User>> {
      const denied = adminOnly(ctx);
      if (denied) return fail(denied);
      const outcome = await store.transaction(async (tx): Promise<User | RuleError> => {
        const before = await tx.users.findById(userId);
        if (!before) return userNotFound();
        if (before.status === "active") return { code: "user_already_active", message: "這位使用者已經啟用" };
        const after = await tx.users.update(userId, { status: "active" });
        if (!after) return userNotFound();
        await tx.auditLog.append({
          occurredAt: ctx.now,
          actor: ctx.actor,
          action: "user.activated",
          target: { type: "user", id: userId },
          summary: { name: after.name, before: before.status, after: after.status },
        });
        return after;
      });
      if ("code" in outcome) return fail(outcome);
      return { ok: true, value: outcome, notifications: [{ userId, kind: "user.activated" }] };
    },

    async updateUser(ctx: CommandContext, userId: number, raw: UpdateUserInput): Promise<CommandResult<User>> {
      const denied = adminOnly(ctx);
      if (denied) return fail(denied);
      const name = validateUserName(raw.name);
      if (!name.ok) return name;
      const note = raw.note.trim();
      const user = await store.transaction(async (tx) => {
        const before = await tx.users.findById(userId);
        if (!before) return null;
        const after = await tx.users.update(userId, { name: name.name, note });
        if (!after) return null;
        await tx.auditLog.append({
          occurredAt: ctx.now,
          actor: ctx.actor,
          action: "user.updated",
          target: { type: "user", id: userId },
          summary: {
            before: { name: before.name, note: before.note },
            after: { name: after.name, note: after.note },
          },
        });
        return after;
      });
      if (!user) return fail(userNotFound());
      return { ok: true, value: user, notifications: [] };
    },
  };

  const queries = {
    /** 依 id 排序；可以依狀態篩選 */
    async listUsers(filter: { status?: UserStatus } = {}): Promise<User[]> {
      const users = await store.users.list();
      return filter.status ? users.filter((u) => u.status === filter.status) : users;
    },

    async countUsersByStatus(): Promise<Record<UserStatus, number>> {
      const counts: Record<UserStatus, number> = { pending: 0, active: 0, disabled: 0 };
      for (const user of await store.users.list()) counts[user.status]++;
      return counts;
    },

    async findUser(id: number): Promise<User | null> {
      return store.users.findById(id);
    },

    async findUserByLineUserId(lineUserId: string): Promise<User | null> {
      return store.users.findByLineUserId(lineUserId);
    },

    async listLifts(): Promise<Lift[]> {
      return store.lifts.list();
    },

    async findLift(id: number): Promise<Lift | null> {
      return store.lifts.findById(id);
    },

    async listAuditLog(): Promise<AuditEntry[]> {
      return store.auditLog.list();
    },
  };

  return { commands: { ...commands, ...userCommands, ...adminUserCommands }, queries };
}

export type ReservationRules = ReturnType<typeof createReservationRules>;
