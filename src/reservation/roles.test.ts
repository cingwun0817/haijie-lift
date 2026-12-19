import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, Role, User } from "./types";
import { testSerialNumber } from "@/reservation/test-serial";

const now = new Date("2026-12-14T10:00:00+08:00");
const systemAdmin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };
const onPlatform = (u: User): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "platform", now });
const inChat = (u: User): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "chat", now });

let store: Store;
let rules: ReservationRules;
let siteId: number;

beforeEach(async () => {
  store = createMemoryStore();
  rules = createReservationRules(store);
  siteId = (await store.sites.insert({ name: "北廠", status: "active" })).id;
});

/** 建立一位已啟用、指定角色的人 */
async function person(name: string, role: Role = "user", lineUserId = `U-${name}`): Promise<User> {
  const registered = await rules.commands.registerUser({ now }, { lineUserId, name, phone: "0912345678", trade: "partition" });
  if (!registered.ok) throw new Error(registered.error.message);
  const activated = await rules.commands.activateUser(systemAdmin, registered.value.id);
  if (!activated.ok) throw new Error(activated.error.message);
  if (role === "user") return activated.value;
  const changed = await rules.commands.changeUserRole(systemAdmin, registered.value.id, role);
  if (!changed.ok) throw new Error(changed.error.message);
  return changed.value;
}

async function pending(name: string): Promise<User> {
  const registered = await rules.commands.registerUser({ now }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
  if (!registered.ok) throw new Error(registered.error.message);
  return registered.value;
}

describe("角色", () => {
  it("新加入的人預設角色是使用者", async () => {
    expect((await pending("小明")).role).toBe("user");
  });

  it("最高管理者可以調整其他人的角色，並寫入操作紀錄", async () => {
    const boss = await person("老闆", "super_manager");
    const ming = await person("小明");

    const result = await rules.commands.changeUserRole(onPlatform(boss), ming.id, "manager");

    expect(result).toEqual({ ok: true, value: { ...ming, role: "manager" }, notifications: [] });
    expect((await rules.queries.listAuditLog())[0]).toEqual({
      id: expect.any(Number),
      occurredAt: now,
      actor: { type: "user", userId: boss.id },
      actorRole: "super_manager",
      channel: "platform",
      action: "user.role_changed",
      target: { type: "user", id: ming.id },
      summary: { name: "小明", before: "user", after: "manager" },
    });
  });

  it("最高管理者不能改自己的角色", async () => {
    const boss = await person("老闆", "super_manager");

    expect(await rules.commands.changeUserRole(onPlatform(boss), boss.id, "user")).toEqual({
      ok: false,
      error: { code: "forbidden", message: "不能調整自己的角色" },
    });
    expect((await rules.queries.findUser(boss.id))?.role).toBe("super_manager");
  });

  it("系統管理員可以調整任何人的角色", async () => {
    const ming = await person("小明");

    const result = await rules.commands.changeUserRole(systemAdmin, ming.id, "super_manager");

    expect(result.ok && result.value.role).toBe("super_manager");
    expect((await rules.queries.listAuditLog())[0]).toMatchObject({ actorRole: "system_admin", channel: "platform" });
  });

  it("系統管理員把最高管理者降為使用者，角色生效並寫入操作紀錄", async () => {
    const boss = await person("老闆", "super_manager");

    const result = await rules.commands.changeUserRole(systemAdmin, boss.id, "user");

    expect(result.ok && result.value.role).toBe("user");
    expect((await rules.queries.findUser(boss.id))?.role).toBe("user");
    expect((await rules.queries.listAuditLog())[0]).toMatchObject({
      actor: { type: "admin", adminId: 1 },
      actorRole: "system_admin",
      action: "user.role_changed",
      target: { type: "user", id: boss.id },
      summary: { name: "老闆", before: "super_manager", after: "user" },
    });
  });

  it("管理者和使用者不能調整角色", async () => {
    const manager = await person("組長", "manager");
    const ming = await person("小明");
    const before = await rules.queries.listAuditLog();

    for (const ctx of [onPlatform(manager), onPlatform(ming)]) {
      expect(await rules.commands.changeUserRole(ctx, ming.id, "manager")).toEqual({
        ok: false,
        error: { code: "forbidden", message: "只有最高管理者可以調整角色" },
      });
    }
    expect((await rules.queries.findUser(ming.id))?.role).toBe("user");
    expect(await rules.queries.listAuditLog()).toEqual(before);
  });

  it("角色沒有改變時成功，但不寫操作紀錄", async () => {
    const ming = await person("小明");
    const before = await rules.queries.listAuditLog();

    expect((await rules.commands.changeUserRole(systemAdmin, ming.id, "user")).ok).toBe(true);
    expect(await rules.queries.listAuditLog()).toEqual(before);
  });

  it("角色不正確或找不到人時失敗", async () => {
    const ming = await person("小明");

    expect(await rules.commands.changeUserRole(systemAdmin, ming.id, "owner" as Role)).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "角色不正確" },
    });
    expect(await rules.commands.changeUserRole(systemAdmin, ming.id + 100, "manager")).toEqual({
      ok: false,
      error: { code: "user_not_found", message: "找不到這位使用者" },
    });
  });
});

describe("管理者只能處理角色為使用者的人", () => {
  it("管理者可以啟用和編輯角色為使用者的人", async () => {
    const manager = await person("組長", "manager");
    const newbie = await pending("新人");

    expect((await rules.commands.activateUser(onPlatform(manager), newbie.id)).ok).toBe(true);
    expect((await rules.commands.updateUser(onPlatform(manager), newbie.id, { name: "新人", note: "早班" })).ok).toBe(
      true,
    );
    expect((await rules.queries.listAuditLog())[0]).toMatchObject({
      actor: { type: "user", userId: manager.id },
      actorRole: "manager",
      channel: "platform",
      action: "user.updated",
    });
  });

  it("管理者不能啟用或編輯管理者和最高管理者", async () => {
    const manager = await person("組長", "manager");
    const other = await person("副組長", "manager");
    const boss = await person("老闆", "super_manager");
    const pendingManager = await pending("新組長");
    await rules.commands.changeUserRole(systemAdmin, pendingManager.id, "manager");

    expect(await rules.commands.updateUser(onPlatform(manager), other.id, { name: "改名", note: "" })).toEqual({
      ok: false,
      error: { code: "forbidden", message: "管理者只能處理角色為使用者的人，副組長是管理者" },
    });
    expect(await rules.commands.updateUser(onPlatform(manager), boss.id, { name: "改名", note: "" })).toEqual({
      ok: false,
      error: { code: "forbidden", message: "管理者只能處理角色為使用者的人，老闆是最高管理者" },
    });
    expect((await rules.commands.activateUser(onPlatform(manager), pendingManager.id)).ok).toBe(false);
    expect((await rules.queries.findUser(other.id))?.name).toBe("副組長");
    expect((await rules.queries.findUser(pendingManager.id))?.status).toBe("pending");
  });

  it("管理者不能編輯自己（自己的角色也是管理者）", async () => {
    const manager = await person("組長", "manager");

    expect((await rules.commands.updateUser(onPlatform(manager), manager.id, { name: "改名", note: "" })).ok).toBe(false);
  });

  it("最高管理者可以啟用和編輯任何人", async () => {
    const boss = await person("老闆", "super_manager");
    const manager = await person("組長", "manager");

    expect((await rules.commands.updateUser(onPlatform(boss), manager.id, { name: "組長", note: "A 區" })).ok).toBe(true);
    expect((await rules.commands.updateUser(onPlatform(boss), boss.id, { name: "老闆", note: "" })).ok).toBe(true);
  });

  it("管理者可以管理自走車", async () => {
    const manager = await person("組長", "manager");

    const created = await rules.commands.createLift(onPlatform(manager), { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "a", note: "" });

    expect(created.ok).toBe(true);
    expect((await rules.queries.listAuditLog())[0]).toMatchObject({ actorRole: "manager", channel: "platform" });
  });

  it("角色為使用者的人不能管理自走車或人員", async () => {
    const ming = await person("小明");
    const other = await pending("新人");

    expect(await rules.commands.createLift(onPlatform(ming), { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "a", note: "" })).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有管理者可以執行這個動作" },
    });
    expect((await rules.commands.activateUser(onPlatform(ming), other.id)).ok).toBe(false);
    expect(await rules.queries.listLifts()).toEqual([]);
  });
});

describe("聊天室裡一律套用使用者規則", () => {
  it("最高管理者在聊天室裡不能做管理動作", async () => {
    const boss = await person("老闆", "super_manager");
    const newbie = await pending("新人");

    expect(await rules.commands.activateUser(inChat(boss), newbie.id)).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有管理者可以執行這個動作" },
    });
    expect((await rules.commands.changeUserRole(inChat(boss), newbie.id, "manager")).ok).toBe(false);
  });

  it("沒有帶操作管道的使用者視為在聊天室", async () => {
    const boss = await person("老闆", "super_manager");
    const newbie = await pending("新人");

    const result = await rules.commands.activateUser({ actor: { type: "user", userId: boss.id }, now }, newbie.id);

    expect(result.ok).toBe(false);
  });

  it("管理者在聊天室預約，操作紀錄記下他的角色和聊天室", async () => {
    const manager = await person("組長", "manager");
    const lift = await rules.commands.createLift(systemAdmin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "a", note: "" });
    if (!lift.ok) throw new Error();

    const reserved = await rules.commands.reserve(inChat(manager), { liftId: lift.value.id, startDate: "2026-12-15", endDate: "2026-12-15" });
    if (!reserved.ok) throw new Error(reserved.error.message);
    await rules.commands.cancelReservation(inChat(manager), reserved.value.id);

    const [cancelled, created] = await rules.queries.listAuditLog();
    expect(created).toMatchObject({ action: "reservation.created", actorRole: "manager", channel: "chat" });
    expect(cancelled).toMatchObject({ action: "reservation.cancelled", actorRole: "manager", channel: "chat" });
  });

  it("首次加入記為使用者在聊天室的操作", async () => {
    await pending("新人");

    expect((await rules.queries.listAuditLog())[0]).toMatchObject({
      action: "user.registered",
      actorRole: "user",
      channel: "chat",
    });
  });
});

describe("角色或狀態改變後，下一個請求就立刻生效", () => {
  it("管理者被降為使用者後，下一個指令就沒有管理權限", async () => {
    const manager = await person("組長", "manager");
    const newbie = await pending("新人");
    await rules.commands.changeUserRole(systemAdmin, manager.id, "user");

    expect((await rules.commands.activateUser(onPlatform(manager), newbie.id)).ok).toBe(false);
  });

  it("使用者被升為管理者後，下一個指令就有管理權限", async () => {
    const ming = await person("小明");
    const newbie = await pending("新人");
    await rules.commands.changeUserRole(systemAdmin, ming.id, "manager");

    expect((await rules.commands.activateUser(onPlatform(ming), newbie.id)).ok).toBe(true);
  });

  it("已停用的管理者在平台上不能做任何事", async () => {
    const manager = await person("組長", "manager");
    const newbie = await pending("新人");
    // 停用的指令屬於 #8，直接把狀態寫進儲存
    await store.users.update(manager.id, { status: "disabled" });

    expect(await rules.commands.activateUser(onPlatform(manager), newbie.id)).toEqual({
      ok: false,
      error: { code: "forbidden", message: "你的帳號目前不能使用平台" },
    });
    expect(await rules.queries.operator(onPlatform(manager))).toEqual({
      role: "manager",
      channel: "platform",
      status: "disabled",
      userId: manager.id,
    });
  });

  it("找不到操作者時拒絕", async () => {
    const newbie = await pending("新人");

    expect(
      await rules.commands.activateUser({ actor: { type: "user", userId: 999 }, channel: "platform", now }, newbie.id),
    ).toEqual({ ok: false, error: { code: "forbidden", message: "你的帳號目前不能使用平台" } });
    expect(await rules.queries.operator({ actor: { type: "user", userId: 999 }, channel: "platform" })).toBeNull();
  });
});
