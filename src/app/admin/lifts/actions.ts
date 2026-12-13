"use server";

import { revalidatePath } from "next/cache";
import type { CreateLiftInput, UpdateLiftInput } from "@/reservation/rules";
import type { RuleError } from "@/reservation/types";
import { app } from "@/server/app";
import { adminContext, asString } from "../admin-context";

export type LiftActionResult = { ok: true } | { ok: false; error: RuleError };

export async function createLiftAction(input: CreateLiftInput): Promise<LiftActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.createLift(ctx, {
    code: asString(input?.code),
    name: asString(input?.name),
    note: asString(input?.note),
  });
  if (!result.ok) return result;
  revalidatePath("/admin/lifts");
  return { ok: true };
}

export async function updateLiftAction(liftId: number, input: UpdateLiftInput): Promise<LiftActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.updateLift(ctx, Number(liftId), {
    name: asString(input?.name),
    note: asString(input?.note),
  });
  if (!result.ok) return result;
  revalidatePath("/admin/lifts");
  return { ok: true };
}
