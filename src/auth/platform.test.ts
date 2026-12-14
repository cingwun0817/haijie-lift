import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "@/reservation/memory-store";
import { createReservationRules, type ReservationRules } from "@/reservation/rules";
import type { Store } from "@/reservation/store";
import type { Role, User } from "@/reservation/types";
import { canEnterAdmin, lineLoginOutcome, resolvePlatformAccess } from "./platform";
import type { PlatformSession } from "./session-token";

const now = new Date("2026-12-14T10:00:00+08:00");
const expiresAt = now.getTime() + 1000;
const systemAdmin = { actor: { type: "admin" as const, adminId: 1 }, now };

let store: Store;
let rules: ReservationRules;

beforeEach(() => {
  store = createMemoryStore();
  rules = createReservationRules(store);
});

async function person(name: string, role: Role = "user", activate = true): Promise<User> {
  const r = await rules.commands.registerUser({ now }, { lineUserId: `U${name}`, name, phone: "0912345678", trade: "partition" });
  if (!r.ok) throw new Error(r.error.message);
  if (activate) await rules.commands.activateUser(systemAdmin, r.value.id);
  if (role !== "user") await rules.commands.changeUserRole(systemAdmin, r.value.id, role);
  return (await rules.queries.findUser(r.value.id))!;
}

const lineSession = (u: User): PlatformSession => ({ kind: "line", userId: u.id, expiresAt });

describe("LINE 登入後的去處", () => {
  it("尚未加入、待啟用、已停用的人各自看到對應的說明頁；已啟用的人進平台", () => {
    expect(lineLoginOutcome(null)).toEqual({ ok: false, reason: "not_joined" });
    expect(lineLoginOutcome({ status: "pending" })).toEqual({ ok: false, reason: "pending" });
    expect(lineLoginOutcome({ status: "disabled" })).toEqual({ ok: false, reason: "disabled" });
    expect(lineLoginOutcome({ status: "active" })).toEqual({ ok: true });
  });
});

describe("平台存取", () => {
  it("沒有登入時是 anonymous", async () => {
    expect(await resolvePlatformAccess(rules, null)).toEqual({ kind: "anonymous" });
  });

  it("系統管理員可以進管理頁面，權限等同最高管理者", async () => {
    const access = await resolvePlatformAccess(rules, { kind: "system_admin", adminId: 1, username: "admin", expiresAt });

    expect(access.kind).toBe("ok");
    if (access.kind !== "ok") return;
    expect(access.viewer).toMatchObject({ displayName: "admin", roleLabel: "系統管理員" });
    expect(access.viewer.operator).toMatchObject({ role: "system_admin", channel: "platform" });
    expect(canEnterAdmin(access.viewer)).toBe(true);
  });

  it("角色為使用者的人能登入平台，但進不了管理頁面", async () => {
    const ming = await person("小明");

    const access = await resolvePlatformAccess(rules, lineSession(ming));

    expect(access.kind).toBe("ok");
    if (access.kind === "ok") expect(canEnterAdmin(access.viewer)).toBe(false);
  });

  it("管理者和最高管理者可以進管理頁面，指令情境的操作管道是平台", async () => {
    for (const role of ["manager", "super_manager"] as const) {
      const p = await person(`${role}`, role);
      const access = await resolvePlatformAccess(rules, lineSession(p));
      expect(access.kind === "ok" && canEnterAdmin(access.viewer)).toBe(true);
      if (access.kind === "ok") {
        expect(access.viewer.context).toEqual({ actor: { type: "user", userId: p.id }, channel: "platform" });
      }
    }
  });

  it("待啟用的人沒有平台權限，導向說明頁", async () => {
    const newbie = await person("新人", "user", false);

    expect(await resolvePlatformAccess(rules, lineSession(newbie))).toEqual({ kind: "blocked", reason: "pending" });
  });

  it("session 裡的使用者已經不存在時，當作沒有登入", async () => {
    expect(await resolvePlatformAccess(rules, { kind: "line", userId: 999, expiresAt })).toEqual({ kind: "anonymous" });
  });
});

describe("角色或狀態改變後，下一個請求就立刻生效", () => {
  it("管理者被停用後，下一個請求就進不了平台", async () => {
    const manager = await person("組長", "manager");
    const session = lineSession(manager);
    expect((await resolvePlatformAccess(rules, session)).kind).toBe("ok");

    const disabled = await rules.commands.disableUser(systemAdmin, manager.id);
    expect(disabled.ok).toBe(true);

    expect(await resolvePlatformAccess(rules, session)).toEqual({ kind: "blocked", reason: "disabled" });
  });

  it("管理者被降為使用者後，同一個 session 的下一個請求就進不了管理頁面", async () => {
    const manager = await person("組長", "manager");
    const session = lineSession(manager);

    await rules.commands.changeUserRole(systemAdmin, manager.id, "user");
    const access = await resolvePlatformAccess(rules, session);

    expect(access.kind === "ok" && canEnterAdmin(access.viewer)).toBe(false);
    if (access.kind === "ok") expect(access.viewer.roleLabel).toBe("使用者");
  });

  it("使用者被升為管理者後，同一個 session 的下一個請求就能進管理頁面", async () => {
    const ming = await person("小明");
    const session = lineSession(ming);

    await rules.commands.changeUserRole(systemAdmin, ming.id, "manager");

    const access = await resolvePlatformAccess(rules, session);
    expect(access.kind === "ok" && canEnterAdmin(access.viewer)).toBe(true);
  });
});
