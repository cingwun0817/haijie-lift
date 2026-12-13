"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/auth/session";
import type { CreateLiftInput, UpdateLiftInput } from "@/reservation/rules";
import type { CommandContext, RuleError } from "@/reservation/types";
import { app } from "@/server/app";

export type LiftActionResult = { ok: true } | { ok: false; error: RuleError };

async function adminContext(): Promise<CommandContext> {
  const session = await requireAdmin();
  return { actor: { type: "admin", adminId: session.adminId }, now: new Date() };
}

// Server Action 的參數來自瀏覽器，不能相信型別，一律轉成字串
const text = (v: unknown) => (typeof v === "string" ? v : "");

export async function createLiftAction(input: CreateLiftInput): Promise<LiftActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.createLift(ctx, {
    code: text(input?.code),
    name: text(input?.name),
    note: text(input?.note),
  });
  if (!result.ok) return result;
  revalidatePath("/admin/lifts");
  return { ok: true };
}

export async function updateLiftAction(liftId: number, input: UpdateLiftInput): Promise<LiftActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.updateLift(ctx, Number(liftId), {
    name: text(input?.name),
    note: text(input?.note),
  });
  if (!result.ok) return result;
  revalidatePath("/admin/lifts");
  return { ok: true };
}
