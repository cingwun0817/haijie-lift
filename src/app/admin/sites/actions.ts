"use server";

import { revalidatePath } from "next/cache";
import type { SiteInput } from "@/reservation/rules";
import type { RuleError } from "@/reservation/types";
import { app } from "@/server/app";
import { adminContext, asString } from "../admin-context";

export type SiteActionResult = { ok: true } | { ok: false; error: RuleError };

// 廠區名稱會出現在車況表、自走車和 LINE 的卡片上，異動後整個後台都要重新整理
function done(): SiteActionResult {
  revalidatePath("/admin", "layout");
  return { ok: true };
}

export async function createSiteAction(input: SiteInput): Promise<SiteActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.createSite(ctx, { name: asString(input?.name) });
  return result.ok ? done() : result;
}

export async function updateSiteAction(siteId: number, input: SiteInput): Promise<SiteActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.updateSite(ctx, Number(siteId), { name: asString(input?.name) });
  return result.ok ? done() : result;
}

export async function disableSiteAction(siteId: number): Promise<SiteActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.disableSite(ctx, Number(siteId));
  return result.ok ? done() : result;
}

export async function enableSiteAction(siteId: number): Promise<SiteActionResult> {
  const ctx = await adminContext();
  const result = await app().rules.commands.enableSite(ctx, Number(siteId));
  return result.ok ? done() : result;
}
