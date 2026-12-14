"use server";

import { revalidatePath } from "next/cache";
import type { RuleError } from "@/reservation/types";
import { app } from "@/server/app";
import { adminContext, asString } from "../admin-context";

export type RepairActionResult = { ok: true } | { ok: false; error: RuleError };

/** 把報修標記為已處理；不推播給報修的人 */
export async function resolveRepairAction(repairId: number, input: { resolution: string }): Promise<RepairActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.resolveRepair(ctx, Number(repairId), { resolution: asString(input?.resolution) });
  if (!result.ok) return result;
  // 導覽列的待處理件數和車況表的標示都會變
  revalidatePath("/admin", "layout");
  return { ok: true };
}
