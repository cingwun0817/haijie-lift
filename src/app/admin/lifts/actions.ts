"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/auth/session";
import type { CommandContext } from "@/reservation/types";
import { app } from "@/server/app";

export type LiftFormState = { error: string | null; savedAt?: number };

async function adminContext(): Promise<CommandContext> {
  const session = await requireAdmin();
  return { actor: { type: "admin", adminId: session.adminId }, now: new Date() };
}

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");

export async function createLiftAction(_prev: LiftFormState, formData: FormData): Promise<LiftFormState> {
  const ctx = await adminContext();
  const result = await app().rules.commands.createLift(ctx, {
    code: field(formData, "code"),
    name: field(formData, "name"),
    note: field(formData, "note"),
  });
  if (!result.ok) return { error: result.error.message };
  revalidatePath("/admin/lifts");
  return { error: null, savedAt: Date.now() };
}

export async function updateLiftAction(
  liftId: number,
  _prev: LiftFormState,
  formData: FormData,
): Promise<LiftFormState> {
  const ctx = await adminContext();
  const result = await app().rules.commands.updateLift(ctx, liftId, {
    name: field(formData, "name"),
    note: field(formData, "note"),
  });
  if (!result.ok) return { error: result.error.message };
  revalidatePath("/admin/lifts");
  redirect("/admin/lifts");
}
