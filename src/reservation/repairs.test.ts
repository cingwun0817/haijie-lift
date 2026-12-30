import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, Lift, Site, User } from "./types";
import { testSerialNumber } from "@/reservation/test-serial";

// 台灣時間 2026-12-13（日）早上 9 點
const now = new Date("2026-12-13T09:00:00+08:00");
const later = new Date("2026-12-13T10:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

let store: Store;
let rules: ReservationRules;

beforeEach(() => {
  store = createMemoryStore();
  rules = createReservationRules(store);
});

async function site(name: string): Promise<Site> {
  const result = await rules.commands.createSite(admin, { name });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

async function lift(s: Site, code: string): Promise<Lift> {
  const result = await rules.commands.createLift(admin, { siteId: s.id, serialNumber: testSerialNumber(), code, name: `${code} 號車`, note: "" });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

async function user(name: string, activate = true): Promise<User> {
  const result = await rules.commands.registerUser({ now }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  if (!activate) return result.value;
  const activated = await rules.commands.activateUser(admin, result.value.id);
  if (!activated.ok) throw new Error(`setup failed: ${activated.error.message}`);
  return activated.value;
}

async function withRole(u: User, role: "manager" | "super_manager"): Promise<User> {
  const updated = await store.users.update(u.id, { role });
  return updated!;
}

const chat = (u: User, at: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "chat", now: at });
const platform = (u: User, at: Date = later): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "platform", now: at });

async function report(u: User, l: Lift, description = "煞車沒反應", at: Date = now) {
  const result = await rules.commands.reportRepair(chat(u, at), { liftId: l.id, description });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

describe("報修", () => {
  it("已啟用的使用者可以報修：建立待處理的報修，記下車、報修當時的廠區、報修人和故障描述，不產生通知", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const ming = await user("王小明");

    const result = await rules.commands.reportRepair(chat(ming), { liftId: a01.id, description: "  煞車沒反應 " });

    expect(result).toEqual({
      ok: true,
      value: {
        id: expect.any(Number),
        liftId: a01.id,
        siteId: north.id,
        reporterId: ming.id,
        description: "煞車沒反應",
        status: "open",
        createdAt: now,
        resolution: "",
        resolvedAt: null,
        resolvedBy: null,
      },
      notifications: [],
    });
  });

  it("待啟用、已停用的人不能報修", async () => {
    const a01 = await lift(await site("北廠"), "A-01");
    const pending = await user("待啟用的人", false);
    const disabled = await user("離職的人");
    await store.users.update(disabled.id, { status: "disabled" });

    expect(await rules.commands.reportRepair(chat(pending), { liftId: a01.id, description: "壞了" })).toEqual({
      ok: false,
      error: { code: "user_not_active", message: "尚未啟用，請等管理者啟用後再報修" },
    });
    expect(await rules.commands.reportRepair(chat(disabled), { liftId: a01.id, description: "壞了" })).toEqual({
      ok: false,
      error: { code: "user_not_active", message: "你的帳號已停用，如有需要請聯絡管理者" },
    });
    expect(await rules.queries.listRepairs()).toEqual([]);
  });

  it("系統管理員不能報修（報修是使用者在聊天室的操作）", async () => {
    const a01 = await lift(await site("北廠"), "A-01");

    expect(await rules.commands.reportRepair(admin, { liftId: a01.id, description: "壞了" })).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有使用者可以報修" },
    });
  });

  it("故障描述必填，最多 500 個字", async () => {
    const a01 = await lift(await site("北廠"), "A-01");
    const ming = await user("王小明");

    expect(await rules.commands.reportRepair(chat(ming), { liftId: a01.id, description: "   " })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "故障描述不能空白" },
    });
    expect(await rules.commands.reportRepair(chat(ming), { liftId: a01.id, description: "壞".repeat(501) })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "故障描述最多 500 個字" },
    });
    expect((await rules.commands.reportRepair(chat(ming), { liftId: a01.id, description: "壞".repeat(500) })).ok).toBe(true);
  });

  it("已除役或找不到的車不能報修；維修中的車可以", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const b01 = await lift(north, "B-01");
    const ming = await user("王小明");
    await rules.commands.setLiftStatus(admin, a01.id, "retired");
    await rules.commands.setLiftStatus(admin, b01.id, "maintenance");

    expect(await rules.commands.reportRepair(chat(ming), { liftId: a01.id, description: "壞了" })).toEqual({
      ok: false,
      error: { code: "lift_retired", message: `自走車 北廠 ${a01.serialNumber} 已除役，不能報修` },
    });
    expect(await rules.commands.reportRepair(chat(ming), { liftId: 999, description: "壞了" })).toEqual({
      ok: false,
      error: { code: "lift_not_found", message: "找不到這台自走車" },
    });
    expect((await rules.commands.reportRepair(chat(ming), { liftId: b01.id, description: "還是壞的" })).ok).toBe(true);
  });

  it("報修後車子的狀態不變，仍然可以預約，也不會取消既有的預約", async () => {
    const a01 = await lift(await site("北廠"), "A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await rules.commands.reserve(chat(hua), { liftId: a01.id, startDate: "2026-12-15", endDate: "2026-12-15" });

    await report(ming, a01);

    expect(await rules.queries.findLift(a01.id)).toEqual(a01);
    expect((await rules.queries.availableLifts("2026-12-14")).map((l) => l.id)).toEqual([a01.id]);
    expect((await rules.commands.reserve(chat(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" })).ok).toBe(true);
    expect((await rules.queries.dayStatus("2026-12-15"))[0]).toEqual(expect.objectContaining({ state: "reserved" }));
  });

  it("報修寫入操作紀錄：報修人、使用者角色、聊天室、車和故障描述", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const ming = await user("王小明");

    const r = await report(ming, a01);

    expect((await rules.queries.listAuditLog())[0]).toEqual({
      id: expect.any(Number),
      occurredAt: now,
      actor: { type: "user", userId: ming.id },
      actorRole: "user",
      channel: "chat",
      action: "repair.reported",
      target: { type: "repair", id: r.id },
      summary: {
        liftId: a01.id,
        liftCode: "A-01",
        liftSerialNumber: a01.serialNumber,
        siteId: north.id,
        siteName: "北廠",
        userId: ming.id,
        userName: "王小明",
        description: "煞車沒反應",
      },
    });
  });
});

describe("處理報修", () => {
  it("管理者把報修標記為已處理，記下處理說明、時間和處理人，不產生推播，也不改變車子的狀態", async () => {
    const a01 = await lift(await site("北廠"), "A-01");
    const ming = await user("王小明");
    const manager = await withRole(await user("張主任"), "manager");
    const r = await report(ming, a01);

    const result = await rules.commands.resolveRepair(platform(manager), r.id, { resolution: " 已更換電池 " });

    expect(result).toEqual({
      ok: true,
      value: {
        ...r,
        status: "resolved",
        resolution: "已更換電池",
        resolvedAt: later,
        resolvedBy: { type: "user", userId: manager.id },
      },
      notifications: [],
    });
    expect(await rules.queries.findLift(a01.id)).toEqual(a01);
  });

  it("處理說明可以留空，最多 500 個字", async () => {
    const a01 = await lift(await site("北廠"), "A-01");
    const r = await report(await user("王小明"), a01);

    expect(await rules.commands.resolveRepair(admin, r.id, { resolution: "壞".repeat(501) })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "處理說明最多 500 個字" },
    });
    expect(await rules.commands.resolveRepair(admin, r.id, { resolution: "  " })).toEqual(
      expect.objectContaining({ ok: true, value: expect.objectContaining({ status: "resolved", resolution: "" }) }),
    );
  });

  it("已經處理過或找不到的報修不能再處理", async () => {
    const a01 = await lift(await site("北廠"), "A-01");
    const r = await report(await user("王小明"), a01);
    await rules.commands.resolveRepair(admin, r.id, { resolution: "" });

    expect(await rules.commands.resolveRepair(admin, r.id, { resolution: "再一次" })).toEqual({
      ok: false,
      error: { code: "repair_already_resolved", message: "這筆報修已經處理過了" },
    });
    expect(await rules.commands.resolveRepair(admin, 999, { resolution: "" })).toEqual({
      ok: false,
      error: { code: "repair_not_found", message: "找不到這筆報修" },
    });
  });

  it("角色為使用者的人不能處理；管理者在聊天室也不能處理", async () => {
    const a01 = await lift(await site("北廠"), "A-01");
    const ming = await user("王小明");
    const manager = await withRole(await user("張主任"), "manager");
    const r = await report(ming, a01);

    expect(await rules.commands.resolveRepair(platform(ming), r.id, { resolution: "" })).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有管理者可以執行這個動作" },
    });
    expect(await rules.commands.resolveRepair(chat(manager), r.id, { resolution: "" })).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有管理者可以執行這個動作" },
    });
    expect((await rules.queries.listRepairs())[0].status).toBe("open");
  });

  it("處理寫入操作紀錄：處理人、當時的角色、平台、處理說明", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const manager = await withRole(await user("張主任"), "manager");
    const r = await report(await user("王小明"), a01);

    await rules.commands.resolveRepair(platform(manager), r.id, { resolution: "已更換電池" });

    expect((await rules.queries.listAuditLog())[0]).toEqual({
      id: expect.any(Number),
      occurredAt: later,
      actor: { type: "user", userId: manager.id },
      actorRole: "manager",
      channel: "platform",
      action: "repair.resolved",
      target: { type: "repair", id: r.id },
      summary: {
        liftId: a01.id,
        liftCode: "A-01",
        liftSerialNumber: a01.serialNumber,
        siteId: north.id,
        siteName: "北廠",
        before: "open",
        after: "resolved",
        resolution: "已更換電池",
      },
    });
  });
});

describe("報修清單與待處理件數", () => {
  it("依報修時間由新到舊列出，附上車、廠區、報修人和處理人的名字（系統管理員顯示「系統管理員」）", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const b01 = await lift(north, "B-01");
    const ming = await user("王小明");
    const first = await report(ming, a01, "異音", now);
    const second = await report(ming, b01, "不會動", later);
    await rules.commands.resolveRepair(admin, first.id, { resolution: "已上油" });

    const list = await rules.queries.listRepairs();

    expect(list.map((r) => [r.id, r.lift.code, r.site.name, r.reporterName, r.status, r.resolverName])).toEqual([
      [second.id, "B-01", "北廠", "王小明", "open", null],
      [first.id, "A-01", "北廠", "王小明", "resolved", "系統管理員"],
    ]);
  });

  it("可以依狀態和報修當時的廠區篩選；車換廠區後，舊的報修仍屬於原本的廠區", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    const a01 = await lift(north, "A-01");
    const s01 = await lift(south, "S-01");
    const ming = await user("王小明");
    const ra = await report(ming, a01);
    const rs = await report(ming, s01, "壞了", later);
    await rules.commands.resolveRepair(admin, rs.id, { resolution: "" });
    await rules.commands.moveLift(admin, a01.id, { siteId: south.id });

    expect((await rules.queries.listRepairs({ siteId: north.id })).map((r) => r.id)).toEqual([ra.id]);
    expect((await rules.queries.listRepairs({ siteId: north.id }))[0].site.name).toBe("北廠");
    expect((await rules.queries.listRepairs({ status: "open" })).map((r) => r.id)).toEqual([ra.id]);
    expect((await rules.queries.listRepairs({ status: "resolved", siteId: south.id })).map((r) => r.id)).toEqual([rs.id]);
    expect(await rules.queries.listRepairs({ status: "resolved", siteId: north.id })).toEqual([]);
  });

  it("待處理件數和每台車的待處理件數：只算待處理的，處理後減少", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const b01 = await lift(north, "B-01");
    await lift(north, "C-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const r1 = await report(ming, a01);
    await report(hua, a01, "異音");
    await report(ming, b01);

    expect(await rules.queries.countOpenRepairs()).toBe(3);
    expect(await rules.queries.openRepairCounts()).toEqual({ [a01.id]: 2, [b01.id]: 1 });

    await rules.commands.resolveRepair(admin, r1.id, { resolution: "" });

    expect(await rules.queries.countOpenRepairs()).toBe(2);
    expect(await rules.queries.openRepairCounts()).toEqual({ [a01.id]: 1, [b01.id]: 1 });
  });
});
