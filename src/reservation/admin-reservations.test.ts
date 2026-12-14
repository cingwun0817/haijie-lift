import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import type { Store } from "./store";
import {
  createReservationRules,
  managerCancelNotifications,
  reassignNotifications,
  RESERVATION_LIST_PAGE_SIZE,
  type ReservationRules,
} from "./rules";
import type { CommandContext, Lift, Reservation, Role, Site, User } from "./types";

// 台灣時間 2026-12-15（二）上午 10 點
const now = new Date("2026-12-15T10:00:00+08:00");
const systemAdmin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };
const onPlatform = (u: User): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "platform", now });
const inChat = (u: User): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "chat", now });

let store: Store;
let rules: ReservationRules;
let north: Site;
let south: Site;

beforeEach(async () => {
  store = createMemoryStore();
  rules = createReservationRules(store);
  north = await store.sites.insert({ name: "北廠", status: "active" });
  south = await store.sites.insert({ name: "南廠", status: "active" });
});

async function lift(site: Site, code: string, name = `${code} 號車`): Promise<Lift> {
  const result = await rules.commands.createLift(systemAdmin, { siteId: site.id, code, name, note: "" });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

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

async function reserveFor(by: CommandContext, u: User, l: Lift, date: string, note?: string): Promise<Reservation> {
  const result = await rules.commands.adminReserve(by, { userId: u.id, liftId: l.id, date, note });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe("管理者補登", () => {
  it("管理者可以替已啟用的使用者補登過去的日期，建立者記為管理者，並寫入操作紀錄（角色、平台）", async () => {
    const boss = await person("陳經理", "manager");
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");

    const result = await rules.commands.adminReserve(onPlatform(boss), { userId: ming.id, liftId: a01.id, date: "2026-11-30" });

    expect(result).toEqual({
      ok: true,
      notifications: [],
      value: expect.objectContaining({
        date: "2026-11-30",
        liftId: a01.id,
        siteId: north.id,
        userId: ming.id,
        status: "active",
        createdBy: { type: "user", userId: boss.id },
      }),
    });
    expect((await rules.queries.listAuditLog())[0]).toEqual({
      id: expect.any(Number),
      occurredAt: now,
      actor: { type: "user", userId: boss.id },
      actorRole: "manager",
      channel: "platform",
      action: "reservation.created",
      target: { type: "reservation", id: result.ok ? result.value.id : -1 },
      summary: {
        date: "2026-11-30",
        liftId: a01.id,
        liftCode: "A-01",
        siteId: north.id,
        siteName: "北廠",
        userId: ming.id,
        userName: "王小明",
        note: "",
      },
    });
  });

  it("不受 14 天上限限制：可以補登一個月後的日期", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");

    const r = await reserveFor(systemAdmin, ming, a01, "2027-01-20");

    expect(r.date).toBe("2027-01-20");
  });

  it("補登時可以填備註（去掉頭尾空白）；超過長度上限時擋下", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");

    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16", "  早上 7 點到場  ");

    expect(r.note).toBe("早上 7 點到場");
    const tooLong = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, date: "2026-12-17", note: "字".repeat(201) });
    expect(tooLong).toEqual({ ok: false, error: { code: "invalid_input", message: "備註最多 200 個字" } });
  });

  it("仍然遵守一天一車一人：那天這個人已經有預約時擋下，訊息寫出他的名字", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const b01 = await lift(south, "B-01");
    await reserveFor(systemAdmin, ming, a01, "2026-12-01");

    const result = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: b01.id, date: "2026-12-01" });

    expect(result).toEqual({
      ok: false,
      error: { code: "user_has_reservation", message: "王小明在 12/1（二）已經預約了自走車 北廠 A-01，一天只能預約一台" },
    });
  });

  it("仍然遵守一天一車一人：那天這台車已經被別人預約時擋下", async () => {
    const ming = await person("王小明");
    const hua = await person("李小華");
    const a01 = await lift(north, "A-01");
    await reserveFor(systemAdmin, hua, a01, "2026-12-01");

    const result = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, date: "2026-12-01" });

    expect(result).toEqual({
      ok: false,
      error: { code: "lift_taken", message: "自走車 北廠 A-01 在 12/1（二）已被李小華預約，請改選別台" },
    });
  });

  it("待啟用、已停用的使用者不能被補登", async () => {
    const a01 = await lift(north, "A-01");
    const registered = await rules.commands.registerUser({ now }, { lineUserId: "U-new", name: "新人", phone: "0912345678", trade: "putty" });
    if (!registered.ok) throw new Error("setup failed");
    const gone = await person("離職者");
    await rules.commands.disableUser(systemAdmin, gone.id);

    expect(await rules.commands.adminReserve(systemAdmin, { userId: registered.value.id, liftId: a01.id, date: "2026-12-16" })).toEqual({
      ok: false,
      error: { code: "user_not_active", message: "新人尚未啟用，不能預約" },
    });
    expect(await rules.commands.adminReserve(systemAdmin, { userId: gone.id, liftId: a01.id, date: "2026-12-16" })).toEqual({
      ok: false,
      error: { code: "user_not_active", message: "離職者已停用，不能預約" },
    });
  });

  it("維修中的自走車不能被補登", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    await rules.commands.setLiftStatus(systemAdmin, a01.id, "maintenance");

    const result = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, date: "2026-12-16" });

    expect(result).toEqual({ ok: false, error: { code: "lift_unavailable", message: "自走車 北廠 A-01 維修中，不能預約" } });
  });

  it("日期格式不對時擋下", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");

    expect(await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, date: "2026-13-01" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "日期格式不正確" },
    });
  });

  it("只有管理者以上能補登：角色為使用者的人、或管理者在聊天室裡都不行", async () => {
    const ming = await person("王小明");
    const boss = await person("陳經理", "manager");
    const a01 = await lift(north, "A-01");

    for (const ctx of [onPlatform(ming), inChat(boss)]) {
      expect(await rules.commands.adminReserve(ctx, { userId: ming.id, liftId: a01.id, date: "2026-12-16" })).toEqual({
        ok: false,
        error: { code: "forbidden", message: "只有管理者可以執行這個動作" },
      });
    }
    expect(await store.reservations.listActive({ from: "2026-12-16", to: "2026-12-16" })).toEqual([]);
  });
});

describe("管理者取消預約", () => {
  it("可以取消預約日當天的預約（不受取消期限限制），推播給預約的使用者，並寫入操作紀錄", async () => {
    const boss = await person("陳經理", "manager");
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01", "一號車");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-15");

    const result = await rules.commands.adminCancelReservation(onPlatform(boss), r.id);

    expect(result).toEqual({
      ok: true,
      value: { ...r, status: "cancelled", cancelledAt: now, cancelledBy: { type: "user", userId: boss.id } },
      notifications: [
        {
          userId: ming.id,
          kind: "reservation.cancelled_by_manager",
          date: "2026-12-15",
          lift: { id: a01.id, code: "A-01", name: "一號車", siteName: "北廠" },
        },
      ],
    });
    expect((await rules.queries.listAuditLog())[0]).toEqual(
      expect.objectContaining({
        actor: { type: "user", userId: boss.id },
        actorRole: "manager",
        channel: "platform",
        action: "reservation.cancelled",
        target: { type: "reservation", id: r.id },
      }),
    );
  });

  it("可以取消過去日期的預約", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-01");

    const result = await rules.commands.adminCancelReservation(systemAdmin, r.id);

    expect(result.ok).toBe(true);
    expect((await store.reservations.findById(r.id))?.status).toBe("cancelled");
  });

  it("已經取消、找不到的預約回報原因", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16");
    await rules.commands.adminCancelReservation(systemAdmin, r.id);

    expect(await rules.commands.adminCancelReservation(systemAdmin, r.id)).toEqual({
      ok: false,
      error: { code: "reservation_not_active", message: "這筆預約已經取消了" },
    });
    expect(await rules.commands.adminCancelReservation(systemAdmin, r.id + 100)).toEqual({
      ok: false,
      error: { code: "reservation_not_found", message: "找不到這筆預約" },
    });
  });

  it("角色為使用者的人不能在平台上取消別人的預約", async () => {
    const ming = await person("王小明");
    const hua = await person("李小華");
    const a01 = await lift(north, "A-01");
    const r = await reserveFor(systemAdmin, hua, a01, "2026-12-16");

    expect(await rules.commands.adminCancelReservation(onPlatform(ming), r.id)).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有管理者可以執行這個動作" },
    });
    expect((await store.reservations.findById(r.id))?.status).toBe("active");
  });
});

describe("管理者改派預約", () => {
  it("改派到同一天另一個廠區的空車：預約記下新的車和廠區，備註保留，推播含新的車號", async () => {
    const boss = await person("陳經理", "manager");
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01", "一號車");
    const b02 = await lift(south, "B-02", "二號車");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16", "早上到");

    const result = await rules.commands.reassignReservation(onPlatform(boss), r.id, b02.id);

    expect(result).toEqual({
      ok: true,
      value: { ...r, liftId: b02.id, siteId: south.id },
      notifications: [
        {
          userId: ming.id,
          kind: "reservation.reassigned",
          date: "2026-12-16",
          from: { id: a01.id, code: "A-01", name: "一號車", siteName: "北廠" },
          to: { id: b02.id, code: "B-02", name: "二號車", siteName: "南廠" },
        },
      ],
    });
    expect(await store.reservations.findById(r.id)).toEqual(expect.objectContaining({ liftId: b02.id, siteId: south.id, note: "早上到" }));
  });

  it("改派寫入操作紀錄：操作者是管理者，記下原本和新的自走車", async () => {
    const boss = await person("陳經理", "manager");
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const b02 = await lift(south, "B-02");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16");

    await rules.commands.reassignReservation(onPlatform(boss), r.id, b02.id);

    expect((await rules.queries.listAuditLog())[0]).toEqual({
      id: expect.any(Number),
      occurredAt: now,
      actor: { type: "user", userId: boss.id },
      actorRole: "manager",
      channel: "platform",
      action: "reservation.reassigned",
      target: { type: "reservation", id: r.id },
      summary: {
        date: "2026-12-16",
        liftId: b02.id,
        liftCode: "B-02",
        siteId: south.id,
        siteName: "南廠",
        userId: ming.id,
        userName: "王小明",
        before: { liftId: a01.id, liftCode: "A-01", siteId: north.id, siteName: "北廠" },
        after: { liftId: b02.id, liftCode: "B-02", siteId: south.id, siteName: "南廠" },
      },
    });
    // 依原本和新的自走車、廠區都查得到這筆改派
    for (const filter of [{ liftId: a01.id }, { liftId: b02.id }, { siteId: north.id }, { siteId: south.id }]) {
      expect((await rules.queries.listAuditLog(filter))[0]?.action).toBe("reservation.reassigned");
    }
  });

  it("可以改派過去日期的預約", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-01");

    const result = await rules.commands.reassignReservation(systemAdmin, r.id, a02.id);

    expect(result.ok && result.value.liftId).toBe(a02.id);
  });

  it("一天一車仍然擋：新的車那天已經被別人預約時擋下，預約不變", async () => {
    const ming = await person("王小明");
    const hua = await person("李小華");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16");
    await reserveFor(systemAdmin, hua, a02, "2026-12-16");

    const result = await rules.commands.reassignReservation(systemAdmin, r.id, a02.id);

    expect(result).toEqual({
      ok: false,
      error: { code: "lift_taken", message: "自走車 北廠 A-02 在 12/16（三）已被李小華預約，請改選別台" },
    });
    expect(await store.reservations.findById(r.id)).toEqual(r);
    expect((await rules.queries.listAuditLog({ action: "reservation.reassigned" }))).toEqual([]);
  });

  it("新的車在維修中、或就是原本那台時擋下", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16");
    await rules.commands.setLiftStatus(systemAdmin, a02.id, "maintenance");

    expect(await rules.commands.reassignReservation(systemAdmin, r.id, a02.id)).toEqual({
      ok: false,
      error: { code: "lift_unavailable", message: "自走車 北廠 A-02 維修中，不能預約" },
    });
    expect(await rules.commands.reassignReservation(systemAdmin, r.id, a01.id)).toEqual({
      ok: false,
      error: { code: "reassign_same_lift", message: "這筆預約已經是自走車 北廠 A-01，請選別台" },
    });
  });

  it("已經取消的預約不能改派", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16");
    await rules.commands.adminCancelReservation(systemAdmin, r.id);

    expect(await rules.commands.reassignReservation(systemAdmin, r.id, a02.id)).toEqual({
      ok: false,
      error: { code: "reservation_not_active", message: "這筆預約已經取消了" },
    });
  });

  it("角色為使用者的人不能改派", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16");

    expect(await rules.commands.reassignReservation(onPlatform(ming), r.id, a02.id)).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有管理者可以執行這個動作" },
    });
  });
});

describe("推播清單", () => {
  const a01 = { id: 1, code: "A-01", name: "一號車" };
  const b02 = { id: 2, code: "B-02", name: "二號車" };
  const northSite: Site = { id: 10, name: "北廠", status: "active" };
  const southSite: Site = { id: 11, name: "南廠", status: "active" };

  it("取消：通知預約的使用者本人一則，寫出日期和自走車", () => {
    expect(managerCancelNotifications({ date: "2026-12-16", userId: 7 }, a01, northSite, 3)).toEqual([
      { userId: 7, kind: "reservation.cancelled_by_manager", date: "2026-12-16", lift: { ...a01, siteName: "北廠" } },
    ]);
    // 系統管理員沒有 userId
    expect(managerCancelNotifications({ date: "2026-12-16", userId: 7 }, a01, northSite, null)).toHaveLength(1);
  });

  it("改派：通知預約的使用者本人一則，含原本和新的車號", () => {
    expect(reassignNotifications({ date: "2026-12-16", userId: 7 }, { lift: a01, site: northSite }, { lift: b02, site: southSite }, 3)).toEqual([
      {
        userId: 7,
        kind: "reservation.reassigned",
        date: "2026-12-16",
        from: { ...a01, siteName: "北廠" },
        to: { ...b02, siteName: "南廠" },
      },
    ]);
  });

  it("管理者處理的是自己的預約時不推播", () => {
    expect(managerCancelNotifications({ date: "2026-12-16", userId: 3 }, a01, northSite, 3)).toEqual([]);
    expect(reassignNotifications({ date: "2026-12-16", userId: 3 }, { lift: a01, site: northSite }, { lift: b02, site: southSite }, 3)).toEqual([]);
  });
});

describe("預約管理頁", () => {
  async function setup() {
    const boss = await person("陳經理", "manager");
    const ming = await person("王小明");
    const hua = await person("李小華");
    const a01 = await lift(north, "A-01");
    const b01 = await lift(south, "B-01");
    const m1 = await reserveFor(systemAdmin, ming, a01, "2026-12-14", "早上到");
    const h1 = await reserveFor(onPlatform(boss), hua, b01, "2026-12-15");
    const m2 = await reserveFor(systemAdmin, ming, b01, "2026-12-16");
    const h2 = await reserveFor(systemAdmin, hua, a01, "2026-12-16");
    await rules.commands.adminCancelReservation(onPlatform(boss), h2.id);
    return { boss, ming, hua, a01, b01, m1, h1, m2, h2 };
  }

  const ids = (rows: { reservation: Reservation }[]) => rows.map((r) => r.reservation.id);

  it("沒有條件時列出全部預約（含已取消），依日期排序；附上自走車、廠區、預約人、建立和取消的人，以及備註", async () => {
    const { m1, h1, m2, h2, a01 } = await setup();

    const { rows, truncated } = await rules.queries.reservationList();

    expect(truncated).toBe(false);
    expect(ids(rows)).toEqual([m1.id, h1.id, m2.id, h2.id]);
    expect(rows[0]).toEqual({
      reservation: expect.objectContaining({ note: "早上到", status: "active" }),
      lift: a01,
      site: north,
      userName: "王小明",
      createdByName: "系統管理員",
      cancelledByName: null,
    });
    expect(rows[1].createdByName).toBe("陳經理");
    expect(rows[3]).toEqual(expect.objectContaining({ reservation: expect.objectContaining({ status: "cancelled" }), cancelledByName: "陳經理" }));
  });

  it("依日期範圍（含頭尾）、廠區、自走車、使用者篩選；多個條件要全部符合", async () => {
    const { ming, hua, a01, b01, m1, h1, m2, h2 } = await setup();

    expect(ids((await rules.queries.reservationList({ from: "2026-12-15", to: "2026-12-16" })).rows)).toEqual([h1.id, m2.id, h2.id]);
    expect(ids((await rules.queries.reservationList({ siteId: north.id })).rows)).toEqual([m1.id, h2.id]);
    expect(ids((await rules.queries.reservationList({ liftId: b01.id })).rows)).toEqual([h1.id, m2.id]);
    expect(ids((await rules.queries.reservationList({ userId: ming.id })).rows)).toEqual([m1.id, m2.id]);
    expect(ids((await rules.queries.reservationList({ userId: hua.id, liftId: a01.id })).rows)).toEqual([h2.id]);
  });

  it("廠區篩選依預約當時的廠區：改派到別的廠區後，歸到新的廠區", async () => {
    const { m1 } = await setup();
    const b09 = await lift(south, "B-09");
    await rules.commands.reassignReservation(systemAdmin, m1.id, b09.id);

    expect(ids((await rules.queries.reservationList({ siteId: north.id })).rows)).not.toContain(m1.id);
    expect(ids((await rules.queries.reservationList({ siteId: south.id })).rows)).toContain(m1.id);
  });

  it("格式不對的日期忽略", async () => {
    await setup();

    expect((await rules.queries.reservationList({ from: "not-a-date" })).rows).toHaveLength(4);
  });

  it("超過一次能列出的筆數時，只列出前面的部分並標示 truncated", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    for (let i = 0; i <= RESERVATION_LIST_PAGE_SIZE; i++) {
      const date = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      await store.reservations.insert({ date, liftId: a01.id, siteId: north.id, userId: ming.id, createdAt: now, createdBy: systemAdmin.actor });
    }

    const { rows, truncated } = await rules.queries.reservationList();

    expect(rows).toHaveLength(RESERVATION_LIST_PAGE_SIZE);
    expect(truncated).toBe(true);
  });
});
