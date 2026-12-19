import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, Lift, Reservation, Role, User } from "./types";
import { testSerialNumber } from "@/reservation/test-serial";

// 台灣時間 2026-12-14（一）早上 10 點
const now = new Date("2026-12-14T10:00:00+08:00");
const systemAdmin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };
const onPlatform = (u: User, at: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "platform", now: at });
const inChat = (u: User, at: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "chat", now: at });

let store: Store;
let rules: ReservationRules;
let siteId: number;

beforeEach(async () => {
  store = createMemoryStore();
  rules = createReservationRules(store);
  siteId = (await store.sites.insert({ name: "北廠", status: "active" })).id;
});

/** 建立一位已啟用、指定角色的人 */
async function person(name: string, role: Role = "user"): Promise<User> {
  const registered = await rules.commands.registerUser({ now }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
  if (!registered.ok) throw new Error(registered.error.message);
  const activated = await rules.commands.activateUser(systemAdmin, registered.value.id);
  if (!activated.ok) throw new Error(activated.error.message);
  if (role === "user") return activated.value;
  const changed = await rules.commands.changeUserRole(systemAdmin, registered.value.id, role);
  if (!changed.ok) throw new Error(changed.error.message);
  return changed.value;
}

async function lift(code: string): Promise<Lift> {
  const result = await rules.commands.createLift(systemAdmin, { siteId, serialNumber: testSerialNumber(), code, name: code, note: "" });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

async function reserve(u: User, l: Lift, date: string, at: Date = now): Promise<Reservation> {
  const result = await rules.commands.reserve(inChat(u, at), { liftId: l.id, startDate: date, endDate: date });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe("停用使用者", () => {
  it("今天以後（含今天）的有效預約全部取消，之前的不動，且不產生推播", async () => {
    const [a01, a02] = [await lift("A-01"), await lift("A-02")];
    const ming = await person("王小明");
    const yesterday = await reserve(ming, a01, "2026-12-13", new Date("2026-12-13T08:00:00+08:00"));
    const today = await reserve(ming, a01, "2026-12-14");
    const later = await reserve(ming, a02, "2026-12-20");

    const result = await rules.commands.disableUser(systemAdmin, ming.id);

    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.user).toEqual({ ...ming, status: "disabled" });
    expect(result.value.cancelled).toEqual([
      {
        reservation: expect.objectContaining({ ...today, status: "cancelled", activeRange: null, activeDays: 0, cancelledAt: now, cancelledBy: systemAdmin.actor }),
        days: { from: "2026-12-14", to: "2026-12-14" },
      },
      {
        reservation: expect.objectContaining({ ...later, status: "cancelled", activeRange: null, activeDays: 0, cancelledAt: now, cancelledBy: systemAdmin.actor }),
        days: { from: "2026-12-20", to: "2026-12-20" },
      },
    ]);
    expect(result.notifications).toEqual([]);
    expect(await store.reservations.findById(yesterday.id)).toEqual(yesterday);
    expect(await rules.queries.myReservations(ming.id, now)).toEqual([]);
  });

  it("進行中的預約：過去的日子保留，今天起取消（原因：停用）；還沒開始的整段取消；不推播", async () => {
    const [a01, a02] = [await lift("A-01"), await lift("A-02")];
    const ming = await person("王小明");
    const ongoing = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, startDate: "2026-12-11", endDate: "2026-12-16" });
    const upcoming = await reserve(ming, a02, "2026-12-20");
    if (!ongoing.ok) throw new Error(ongoing.error.message);

    const result = await rules.commands.disableUser(systemAdmin, ming.id);
    if (!result.ok) throw new Error(result.error.message);

    expect(result.value.cancelled.map((c) => [c.reservation.id, c.days])).toEqual([
      [ongoing.value.id, { from: "2026-12-14", to: "2026-12-16" }],
      [upcoming.id, { from: "2026-12-20", to: "2026-12-20" }],
    ]);
    expect(await store.reservations.findById(ongoing.value.id)).toEqual(
      expect.objectContaining({ status: "active", activeRange: { from: "2026-12-11", to: "2026-12-13" } }),
    );
    expect((await store.reservations.days(ongoing.value.id)).map((d) => d.cancelReason)).toEqual([
      null,
      null,
      null,
      "user_disabled",
      "user_disabled",
      "user_disabled",
    ]);
    expect((await store.reservations.findById(upcoming.id))?.status).toBe("cancelled");
    expect(result.notifications).toEqual([]);
  });

  it("別人的預約不受影響", async () => {
    const a01 = await lift("A-01");
    const [ming, hua] = [await person("王小明"), await person("李小華")];
    await reserve(ming, a01, "2026-12-15");
    const others = await reserve(hua, a01, "2026-12-16");

    await rules.commands.disableUser(systemAdmin, ming.id);

    expect(await store.reservations.findById(others.id)).toEqual(others);
  });

  it("停用和每一筆連帶取消都寫入操作紀錄", async () => {
    const a01 = await lift("A-01");
    const ming = await person("王小明");
    const manager = await person("組長", "manager");
    const r = await reserve(ming, a01, "2026-12-15");
    const before = (await rules.queries.listAuditLog()).length;

    await rules.commands.disableUser(onPlatform(manager), ming.id);

    const added = (await rules.queries.listAuditLog()).slice(0, (await rules.queries.listAuditLog()).length - before);
    expect(added).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor: { type: "user", userId: manager.id },
          actorRole: "manager",
          channel: "platform",
          action: "reservation.cancelled",
          target: { type: "reservation", id: r.id },
          summary: expect.objectContaining({
            startDate: "2026-12-15",
            endDate: "2026-12-15",
            days: { from: "2026-12-15", to: "2026-12-15" },
            userId: ming.id,
            liftCode: "A-01",
            reason: "user.disabled",
          }),
        }),
        expect.objectContaining({
          actor: { type: "user", userId: manager.id },
          actorRole: "manager",
          channel: "platform",
          action: "user.disabled",
          target: { type: "user", id: ming.id },
          summary: { name: "王小明", before: "active", after: "disabled", cancelledReservationIds: [r.id] },
        }),
      ]),
    );
    expect(added).toHaveLength(2);
  });

  it("已經停用的人不能再停用一次，也不寫操作紀錄", async () => {
    const ming = await person("王小明");
    await rules.commands.disableUser(systemAdmin, ming.id);
    const before = (await rules.queries.listAuditLog()).length;

    expect(await rules.commands.disableUser(systemAdmin, ming.id)).toEqual({
      ok: false,
      error: { code: "user_already_disabled", message: "王小明已經停用" },
    });
    expect(await rules.queries.listAuditLog()).toHaveLength(before);
  });

  it("待啟用的人也可以停用", async () => {
    const registered = await rules.commands.registerUser({ now }, { lineUserId: "U-x", name: "陌生人", phone: "0912345678", trade: "putty" });
    if (!registered.ok) throw new Error(registered.error.message);

    const result = await rules.commands.disableUser(systemAdmin, registered.value.id);

    expect(result.ok && result.value.user.status).toBe("disabled");
  });

  it("找不到使用者時失敗", async () => {
    expect(await rules.commands.disableUser(systemAdmin, 999)).toEqual({
      ok: false,
      error: { code: "user_not_found", message: expect.any(String) },
    });
  });
});

describe("已停用的使用者不能預約", () => {
  it("預約時回覆帳號已停用", async () => {
    const a01 = await lift("A-01");
    const ming = await person("王小明");
    await rules.commands.disableUser(systemAdmin, ming.id);

    expect(await rules.commands.reserve(inChat(ming), { liftId: a01.id, startDate: "2026-12-15", endDate: "2026-12-15" })).toEqual({
      ok: false,
      error: { code: "user_not_active", message: "你的帳號已停用，如有需要請聯絡管理者" },
    });
    expect(await rules.queries.board(now)).toEqual(
      expect.objectContaining({ rows: [expect.objectContaining({ cells: expect.not.arrayContaining([expect.objectContaining({ state: "reserved" })]) })] }),
    );
  });

  it("預約檢查通過後才被停用：交易內再確認一次狀態，不會留下預約", async () => {
    const a01 = await lift("A-01");
    const ming = await person("王小明");
    // 模擬「預約在交易外讀到的都是已啟用，讀完之後管理者停用了他」：
    // 交易外的讀取一律回傳停用前的資料，第一次讀取後馬上停用；交易內用的是鎖定讀取，讀得到最新狀態
    const realFind = store.users.findById.bind(store.users);
    let disabled = false;
    store.users.findById = async (id) => {
      const u = await realFind(id);
      if (id !== ming.id) return u;
      if (!disabled) {
        disabled = true;
        expect((await rules.commands.disableUser(systemAdmin, ming.id)).ok).toBe(true);
      }
      return u && { ...u, status: "active" };
    };

    const result = await rules.commands.reserve(inChat(ming), { liftId: a01.id, startDate: "2026-12-15", endDate: "2026-12-15" });

    expect(result).toEqual({ ok: false, error: { code: "user_not_active", message: "你的帳號已停用，如有需要請聯絡管理者" } });
    expect(await store.reservations.listActiveForUser(ming.id, "2026-12-01")).toEqual([]);
  });
});

describe("重新啟用", () => {
  it("管理者可以重新啟用已停用的使用者，寫入操作紀錄並通知他；之前被取消的預約不會恢復", async () => {
    const a01 = await lift("A-01");
    const ming = await person("王小明");
    const manager = await person("組長", "manager");
    const r = await reserve(ming, a01, "2026-12-15");
    await rules.commands.disableUser(onPlatform(manager), ming.id);

    const result = await rules.commands.activateUser(onPlatform(manager), ming.id);

    expect(result).toEqual({ ok: true, value: { ...ming, status: "active" }, notifications: [{ userId: ming.id, kind: "user.activated" }] });
    expect((await rules.queries.listAuditLog())[0]).toEqual(
      expect.objectContaining({
        actor: { type: "user", userId: manager.id },
        action: "user.activated",
        target: { type: "user", id: ming.id },
        summary: { name: "王小明", before: "disabled", after: "active" },
      }),
    );
    expect((await store.reservations.findById(r.id))?.status).toBe("cancelled");
    // 重新啟用後可以再預約
    expect((await rules.commands.reserve(inChat(ming), { liftId: a01.id, startDate: "2026-12-15", endDate: "2026-12-15" })).ok).toBe(true);
  });
});

describe("停用、重新啟用的權限", () => {
  it("管理者可以停用角色為使用者的人", async () => {
    const ming = await person("王小明");
    const manager = await person("組長", "manager");

    expect((await rules.commands.disableUser(onPlatform(manager), ming.id)).ok).toBe(true);
  });

  it("管理者無法停用或重新啟用管理者和最高管理者", async () => {
    const manager = await person("組長", "manager");
    const other = await person("副組長", "manager");
    const boss = await person("老闆", "super_manager");

    for (const target of [other, boss]) {
      expect(await rules.commands.disableUser(onPlatform(manager), target.id)).toEqual({
        ok: false,
        error: { code: "forbidden", message: expect.stringContaining("管理者只能處理角色為使用者的人") },
      });
      expect((await store.users.findById(target.id))?.status).toBe("active");
    }
    await rules.commands.disableUser(onPlatform(boss), other.id);
    expect((await rules.commands.activateUser(onPlatform(manager), other.id)).ok).toBe(false);
    expect((await store.users.findById(other.id))?.status).toBe("disabled");
  });

  it("最高管理者和系統管理員可以停用、重新啟用管理者和最高管理者", async () => {
    const boss = await person("老闆", "super_manager");
    const manager = await person("組長", "manager");
    const boss2 = await person("老闆娘", "super_manager");

    expect((await rules.commands.disableUser(onPlatform(boss), manager.id)).ok).toBe(true);
    expect((await rules.commands.activateUser(onPlatform(boss), manager.id)).ok).toBe(true);
    expect((await rules.commands.disableUser(systemAdmin, boss2.id)).ok).toBe(true);
    expect((await rules.commands.activateUser(systemAdmin, boss2.id)).ok).toBe(true);
  });

  it("不能停用自己", async () => {
    const boss = await person("老闆", "super_manager");

    expect(await rules.commands.disableUser(onPlatform(boss), boss.id)).toEqual({
      ok: false,
      error: { code: "forbidden", message: "不能停用自己" },
    });
    expect((await store.users.findById(boss.id))?.status).toBe("active");
  });

  it("角色為使用者的人不能停用別人；聊天室裡也不能停用", async () => {
    const ming = await person("王小明");
    const hua = await person("李小華");
    const boss = await person("老闆", "super_manager");

    expect((await rules.commands.disableUser(onPlatform(ming), hua.id)).ok).toBe(false);
    expect((await rules.commands.disableUser(inChat(boss), hua.id)).ok).toBe(false);
    expect((await store.users.findById(hua.id))?.status).toBe("active");
  });

  it("被停用的管理者，下一個指令就不能管理", async () => {
    const boss = await person("老闆", "super_manager");
    const manager = await person("組長", "manager");
    const ming = await person("王小明");

    await rules.commands.disableUser(onPlatform(boss), manager.id);

    expect(await rules.commands.disableUser(onPlatform(manager), ming.id)).toEqual({
      ok: false,
      error: { code: "forbidden", message: "你的帳號目前不能使用平台" },
    });
  });
});

describe("預約天數統計", () => {
  /** 直接寫入儲存，建立任意日期的預約（不受預約期間限制） */
  async function seed(u: User, l: Lift, date: string, cancelled = false): Promise<void> {
    const r = await store.reservations.insert({ startDate: date, endDate: date, liftId: l.id, siteId, liftCode: l.code ?? "", liftSerialNumber: l.serialNumber, userId: u.id, createdAt: now, createdBy: { type: "user", userId: u.id } });
    if (cancelled) {
      await store.reservations.cancelDays(r.id, { from: date, to: date }, { at: now, by: { type: "user", userId: u.id }, reason: "user_cancelled" });
    }
  }

  it("本月和累計只計算有效預約，已取消的不計入；本月包含本月還沒到的日期", async () => {
    const [a01, a02] = [await lift("A-01"), await lift("A-02")];
    const [ming, hua] = [await person("王小明"), await person("李小華")];
    await seed(ming, a01, "2026-11-30");
    await seed(ming, a01, "2026-12-01");
    await seed(ming, a01, "2026-12-14");
    await seed(ming, a02, "2026-12-31");
    await seed(ming, a01, "2026-12-20", true);
    await seed(ming, a01, "2027-01-02");
    await seed(hua, a02, "2026-10-05");
    await seed(hua, a02, "2026-12-15", true);

    expect(await rules.queries.reservationDayCounts(now)).toEqual({
      [ming.id]: { thisMonth: 3, total: 5 },
      [hua.id]: { thisMonth: 0, total: 1 },
    });
  });

  it("每台車各自算天數：同一天預約了 2 台算 2 天", async () => {
    const [a01, a02] = [await lift("A-01"), await lift("A-02")];
    const ming = await person("王小明");
    await seed(ming, a01, "2026-12-14");
    await seed(ming, a02, "2026-12-14");
    await seed(ming, a01, "2026-11-30");

    expect(await rules.queries.reservationDayCounts(now)).toEqual({ [ming.id]: { thisMonth: 2, total: 3 } });
  });

  it("沒有有效預約的人不列出", async () => {
    const a01 = await lift("A-01");
    const ming = await person("王小明");
    await seed(ming, a01, "2026-12-14", true);

    expect(await rules.queries.reservationDayCounts(now)).toEqual({});
  });

  it("「本月」以台灣時間計算：UTC 還是 12/31，台灣已經是 1 月", async () => {
    const a01 = await lift("A-01");
    const ming = await person("王小明");
    await seed(ming, a01, "2026-12-31");
    await seed(ming, a01, "2027-01-01");
    await seed(ming, a01, "2027-01-02");

    // UTC 2026-12-31 16:30 = 台灣時間 2027-01-01 00:30：本月是 1 月
    expect(await rules.queries.reservationDayCounts(new Date("2026-12-31T16:30:00Z"))).toEqual({
      [ming.id]: { thisMonth: 2, total: 3 },
    });
    // UTC 2026-12-31 15:59 = 台灣時間 2026-12-31 23:59：本月還是 12 月
    expect(await rules.queries.reservationDayCounts(new Date("2026-12-31T15:59:00Z"))).toEqual({
      [ming.id]: { thisMonth: 1, total: 3 },
    });
  });

  it("停用連帶取消的預約不再計入", async () => {
    const a01 = await lift("A-01");
    const ming = await person("王小明");
    await seed(ming, a01, "2026-12-10");
    await reserve(ming, a01, "2026-12-15");

    await rules.commands.disableUser(systemAdmin, ming.id);

    expect(await rules.queries.reservationDayCounts(now)).toEqual({ [ming.id]: { thisMonth: 1, total: 1 } });
  });
});
