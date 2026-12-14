"use server";

import { notFound } from "next/navigation";
import { devModeEnabled } from "@/line/dev-mode";
import { MENU_ACTIONS, type MenuAction } from "@/line/adapter";
import type { TranscriptEntry } from "@/line/simulator";
import { isDateString } from "@/lib/taipei-time";
import type { UserStatus } from "@/reservation/types";
import { app } from "@/server/app";

export type SimIdentity = {
  lineUserId: string;
  label: string;
  /** 系統裡綁定這個 LINE user ID 的使用者；名字、電話、工種還沒填完時是 null */
  user: { id: number; name: string; status: UserStatus } | null;
};

export type SimSnapshot = { identities: SimIdentity[]; transcript: TranscriptEntry[] };

/** 開發模式沒有開啟時，這些 Server Action 一律回應 404。 */
function simulator() {
  const sim = devModeEnabled() ? app().simulator : null;
  if (!sim) notFound();
  return sim;
}

// Server Action 的參數來自瀏覽器，不能相信型別
function lineUserIdOf(v: unknown): string {
  if (typeof v !== "string" || !/^U[0-9A-Za-z]{1,63}$/.test(v)) throw new Error("LINE user ID 格式不正確");
  return v;
}

export async function snapshotAction(selected: string | null): Promise<SimSnapshot> {
  const sim = simulator();
  const users = await app().rules.queries.listUsers();
  const byLineId = new Map(users.map((u) => [u.lineUserId, u]));
  const simulated = sim.identities();
  // 模擬器重新啟動後記憶體裡的身分會消失，系統裡已有的使用者仍可以切換過去
  const known = new Set(simulated.map((i) => i.lineUserId));
  const identities: SimIdentity[] = [
    ...simulated,
    ...users.filter((u) => !known.has(u.lineUserId)).map((u) => ({ lineUserId: u.lineUserId, label: u.name })),
  ].map((i) => {
    const user = byLineId.get(i.lineUserId);
    return { ...i, user: user ? { id: user.id, name: user.name, status: user.status } : null };
  });
  const transcript = selected ? sim.transcript(lineUserIdOf(selected)) : [];
  return { identities, transcript };
}

export async function addIdentityAction(label: unknown): Promise<{ lineUserId: string }> {
  const { lineUserId } = simulator().addIdentity(typeof label === "string" ? label.slice(0, 50) : "");
  return { lineUserId };
}

export async function followAction(lineUserId: unknown): Promise<SimSnapshot> {
  const id = lineUserIdOf(lineUserId);
  await simulator().follow(id);
  return snapshotAction(id);
}

export async function unfollowAction(lineUserId: unknown): Promise<SimSnapshot> {
  const id = lineUserIdOf(lineUserId);
  await simulator().unfollow(id);
  return snapshotAction(id);
}

export async function sendTextAction(lineUserId: unknown, text: unknown): Promise<SimSnapshot> {
  const id = lineUserIdOf(lineUserId);
  if (typeof text !== "string" || !text) throw new Error("訊息不能空白");
  await simulator().sendText(id, text.slice(0, 5000));
  return snapshotAction(id);
}

export async function tapMenuAction(lineUserId: unknown, action: unknown): Promise<SimSnapshot> {
  const id = lineUserIdOf(lineUserId);
  const menu = Object.values(MENU_ACTIONS).find((a): a is MenuAction => a === action);
  if (!menu) throw new Error("不認得的選單");
  await simulator().tapMenu(id, menu);
  return snapshotAction(id);
}

/** 按下回覆訊息裡的按鈕；date 是日期選擇器選好的日期 */
export async function postbackAction(
  lineUserId: unknown,
  data: unknown,
  date: unknown,
  label: unknown,
): Promise<SimSnapshot> {
  const id = lineUserIdOf(lineUserId);
  // LINE 的 postback data 最多 300 字元
  if (typeof data !== "string" || !data || data.length > 300) throw new Error("按鈕的內容不正確");
  const picked = typeof date === "string" && isDateString(date) ? date : undefined;
  const shown = typeof label === "string" && label.trim() ? label.slice(0, 300) : "按下按鈕";
  await simulator().postback(id, { data, date: picked, label: shown });
  return snapshotAction(id);
}
