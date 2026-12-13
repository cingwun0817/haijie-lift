import { UniqueViolationError, type Store } from "./store";
import type { AuditEntry, CommandContext, CommandResult, Lift, RuleError } from "./types";

function fail(error: RuleError): { ok: false; error: RuleError } {
  return { ok: false, error };
}

function liftCodeTaken(code: string): RuleError {
  return { code: "lift_code_taken", message: `自走車編號「${code}」已經存在` };
}

function invalid(message: string): RuleError {
  return { code: "invalid_input", message };
}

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

  const queries = {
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

  return { commands, queries };
}

export type ReservationRules = ReturnType<typeof createReservationRules>;
