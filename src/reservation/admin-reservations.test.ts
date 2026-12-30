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
import { testSerialNumber } from "@/reservation/test-serial";

// 台灣時間 2026-12-15（二）上午 10 點
const now = new Date("2026-12-15T10:00:00+08:00");
const systemAdmin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };
const onPlatform = (u: User): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "platform", now });
/** 系統管理員在 now 之後幾個小時操作（同一天） */
const later = (hours: number): CommandContext => ({ ...systemAdmin, now: new Date(now.getTime() + hours * 3_600_000) });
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
  const result = await rules.commands.createLift(systemAdmin, { siteId: site.id, serialNumber: testSerialNumber(), code, name, note: "" });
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

async function reserveFor(by: CommandContext, u: User, l: Lift, date: string, note?: string, endDate = date): Promise<Reservation> {
  const result = await rules.commands.adminReserve(by, { userId: u.id, liftId: l.id, startDate: date, endDate, note });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

describe("管理者補登", () => {
  it("管理者可以替已啟用的使用者補登過去的日期，建立者記為管理者，並寫入操作紀錄（角色、平台）", async () => {
    const boss = await person("陳經理", "manager");
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");

    const result = await rules.commands.adminReserve(onPlatform(boss), { userId: ming.id, liftId: a01.id, startDate: "2026-11-30", endDate: "2026-11-30" });

    expect(result).toEqual({
      ok: true,
      notifications: [],
      value: expect.objectContaining({
        startDate: "2026-11-30",
        endDate: "2026-11-30",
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
        startDate: "2026-11-30",
        endDate: "2026-11-30",
        liftId: a01.id,
        liftCode: "A-01",
        liftSerialNumber: a01.serialNumber,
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

    expect([r.startDate, r.endDate]).toEqual(["2027-01-20", "2027-01-20"]);
  });

  it("補登時可以填備註（去掉頭尾空白）；超過長度上限時擋下", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");

    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16", "  早上 7 點到場  ");

    expect(r.note).toBe("早上 7 點到場");
    const tooLong = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, startDate: "2026-12-17", endDate: "2026-12-17", note: "字".repeat(201) });
    expect(tooLong).toEqual({ ok: false, error: { code: "invalid_input", message: "備註最多 200 個字" } });
  });

  it("這段日期這個人已經預約了別台車時，還可以替他再補登另一台", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const b01 = await lift(south, "B-01");
    await reserveFor(systemAdmin, ming, a01, "2026-12-01", undefined, "2026-12-03");

    const result = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: b01.id, startDate: "2026-12-02", endDate: "2026-12-04" });

    expect(result.ok && result.value).toEqual(expect.objectContaining({ liftId: b01.id, userId: ming.id, startDate: "2026-12-02", endDate: "2026-12-04" }));
  });

  it("那天這個人已經預約了同一台車時擋下，訊息寫出他的名字", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    await reserveFor(systemAdmin, ming, a01, "2026-12-01");

    const result = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, startDate: "2026-12-01", endDate: "2026-12-02" });

    expect(result).toEqual({
      ok: false,
      error: { code: "lift_taken", message: `王小明在 12/1（二）已經預約了自走車 北廠 ${a01.serialNumber}`, blockedDates: ["2026-12-01"] },
    });
  });

  it("仍然遵守一台車一天只屬於一個人：那天這台車已經被別人預約時擋下", async () => {
    const ming = await person("王小明");
    const hua = await person("李小華");
    const a01 = await lift(north, "A-01");
    await reserveFor(systemAdmin, hua, a01, "2026-12-01");

    const result = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, startDate: "2026-12-01", endDate: "2026-12-01" });

    expect(result).toEqual({
      ok: false,
      error: { code: "lift_taken", message: `自走車 北廠 ${a01.serialNumber} 在 12/1（二）已被李小華預約，請改選別台或換日期`, blockedDates: ["2026-12-01"] },
    });
  });

  it("待啟用、已停用的使用者不能被補登", async () => {
    const a01 = await lift(north, "A-01");
    const registered = await rules.commands.registerUser({ now }, { lineUserId: "U-new", name: "新人", phone: "0912345678", trade: "putty" });
    if (!registered.ok) throw new Error("setup failed");
    const gone = await person("離職者");
    await rules.commands.disableUser(systemAdmin, gone.id);

    expect(await rules.commands.adminReserve(systemAdmin, { userId: registered.value.id, liftId: a01.id, startDate: "2026-12-16", endDate: "2026-12-16" })).toEqual({
      ok: false,
      error: { code: "user_not_active", message: "新人尚未啟用，不能預約" },
    });
    expect(await rules.commands.adminReserve(systemAdmin, { userId: gone.id, liftId: a01.id, startDate: "2026-12-16", endDate: "2026-12-16" })).toEqual({
      ok: false,
      error: { code: "user_not_active", message: "離職者已停用，不能預約" },
    });
  });

  it("維修中的自走車不能被補登", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    await rules.commands.setLiftStatus(systemAdmin, a01.id, "maintenance");

    const result = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, startDate: "2026-12-16", endDate: "2026-12-16" });

    expect(result).toEqual({ ok: false, error: { code: "lift_unavailable", message: `自走車 北廠 ${a01.serialNumber} 維修中，不能預約` } });
  });

  it("日期格式不對時擋下", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");

    expect(await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, startDate: "2026-13-01", endDate: "2026-13-01" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "日期格式不正確" },
    });
  });

  it("只有管理者以上能補登：角色為使用者的人、或管理者在聊天室裡都不行", async () => {
    const ming = await person("王小明");
    const boss = await person("陳經理", "manager");
    const a01 = await lift(north, "A-01");

    for (const ctx of [onPlatform(ming), inChat(boss)]) {
      expect(await rules.commands.adminReserve(ctx, { userId: ming.id, liftId: a01.id, startDate: "2026-12-16", endDate: "2026-12-16" })).toEqual({
        ok: false,
        error: { code: "forbidden", message: "只有管理者可以執行這個動作" },
      });
    }
    expect(await store.reservations.listActiveDays({ from: "2026-12-16", to: "2026-12-16" })).toEqual([]);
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
      value: {
        reservation: { ...r, status: "cancelled", activeRange: null, activeDays: 0, cancelledAt: now, cancelledBy: { type: "user", userId: boss.id } },
        split: null,
      },
      notifications: [
        {
          userId: ming.id,
          kind: "reservation.cancelled_by_manager",
          range: { from: "2026-12-15", to: "2026-12-15" },
          lift: { id: a01.id, serialNumber: a01.serialNumber, name: "一號車", siteName: "北廠" },
          record: { event: "cancelled", reservationIds: [r.id] },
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
  it("改派到同一天另一個廠區的空車：預約記下新的車和廠區，備註保留，推播含新的車", async () => {
    const boss = await person("陳經理", "manager");
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01", "一號車");
    const b02 = await lift(south, "B-02", "二號車");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16", "早上到");

    const result = await rules.commands.reassignReservation(onPlatform(boss), r.id, b02.id);

    expect(result).toEqual({
      ok: true,
      value: { reassigned: { ...r, liftId: b02.id, siteId: south.id, liftCode: "B-02", liftSerialNumber: b02.serialNumber }, split: null },
      notifications: [
        {
          userId: ming.id,
          kind: "reservation.reassigned",
          range: { from: "2026-12-16", to: "2026-12-16" },
          from: { id: a01.id, serialNumber: a01.serialNumber, name: "一號車", siteName: "北廠" },
          to: { id: b02.id, serialNumber: b02.serialNumber, name: "二號車", siteName: "南廠" },
          record: { event: "reassigned", reservationIds: [r.id] },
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
        startDate: "2026-12-16",
        endDate: "2026-12-16",
        liftId: b02.id,
        liftCode: "B-02",
        liftSerialNumber: b02.serialNumber,
        siteId: south.id,
        siteName: "南廠",
        userId: ming.id,
        userName: "王小明",
        days: { from: "2026-12-16", to: "2026-12-16" },
        before: { liftId: a01.id, liftCode: "A-01", liftSerialNumber: a01.serialNumber, siteId: north.id, siteName: "北廠" },
        after: { liftId: b02.id, liftCode: "B-02", liftSerialNumber: b02.serialNumber, siteId: south.id, siteName: "南廠" },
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

    expect(result.ok && result.value.reassigned.liftId).toBe(a02.id);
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
      error: { code: "lift_taken", message: `自走車 北廠 ${a02.serialNumber} 在 12/16（三）已被李小華預約，請改選別台或換日期`, blockedDates: ["2026-12-16"] },
    });
    expect(await store.reservations.findById(r.id)).toEqual(r);
    expect((await rules.queries.listAuditLog({ action: "reservation.reassigned" }))).toEqual([]);
  });

  it("預約的人當天已經有別台車時，仍然可以把這筆改派到另一台", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const b01 = await lift(south, "B-01");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16");
    await reserveFor(systemAdmin, ming, a02, "2026-12-16");

    const result = await rules.commands.reassignReservation(systemAdmin, r.id, b01.id);

    expect(result.ok && result.value.reassigned).toEqual(expect.objectContaining({ id: r.id, liftId: b01.id, userId: ming.id }));
    const day16 = await rules.queries.dayStatus("2026-12-16");
    expect(day16.filter((d) => d.reservation?.userId === ming.id).map((d) => d.lift.code).sort()).toEqual(["A-02", "B-01"]);
  });

  it("改派到預約的人當天自己已經預約的另一台車時擋下", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16");
    await reserveFor(systemAdmin, ming, a02, "2026-12-16");

    expect(await rules.commands.reassignReservation(systemAdmin, r.id, a02.id)).toMatchObject({ ok: false, error: { code: "lift_taken", blockedDates: ["2026-12-16"] } });
    expect(await store.reservations.findById(r.id)).toEqual(r);
  });

  it("新的車在維修中、或就是原本那台時擋下", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-16");
    await rules.commands.setLiftStatus(systemAdmin, a02.id, "maintenance");

    expect(await rules.commands.reassignReservation(systemAdmin, r.id, a02.id)).toEqual({
      ok: false,
      error: { code: "lift_unavailable", message: `自走車 北廠 ${a02.serialNumber} 維修中，不能預約` },
    });
    expect(await rules.commands.reassignReservation(systemAdmin, r.id, a01.id)).toEqual({
      ok: false,
      error: { code: "reassign_same_lift", message: `這筆預約已經是自走車 北廠 ${a01.serialNumber}，請選別台` },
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

describe("管理者處理一段日期", () => {
  /** 某位使用者的預約，依開始日排序：[開始日, 結束日, 車號, 廠區, 有效範圍] */
  async function segments(u: User) {
    const { rows } = await rules.queries.reservationList({ userId: u.id });
    // 列表依建立時間排，這裡依開始日重排，方便看出一段預約被拆成哪幾段
    rows.sort((a, b) => a.reservation.startDate.localeCompare(b.reservation.startDate) || a.reservation.id - b.reservation.id);
    return rows.map((r) => [r.reservation.startDate, r.reservation.endDate, r.lift.code, r.site.name, r.reservation.activeRange]);
  }

  it("管理者可以建立開始日在過去的一段預約；超過 14 天被擋", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");

    const past = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, startDate: "2026-11-20", endDate: "2026-12-03" });
    const tooLong = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, startDate: "2026-12-20", endDate: "2027-01-03" });

    expect(past.ok && past.value.activeDays).toBe(14);
    expect(tooLong).toEqual({ ok: false, error: { code: "date_out_of_range", message: "一次最多預約 14 天" } });
  });

  it("管理者補登一段日期時有一天卡住，整段不成立並回傳卡住的日期", async () => {
    const ming = await person("王小明");
    const hua = await person("李小華");
    const a01 = await lift(north, "A-01");
    await reserveFor(systemAdmin, hua, a01, "2026-12-22");

    const result = await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a01.id, startDate: "2026-12-20", endDate: "2026-12-25" });

    expect(!result.ok && result.error.blockedDates).toEqual(["2026-12-22"]);
    expect(await segments(ming)).toEqual([]);
  });

  it("取消中間幾天：前後變成兩段，都是同一位使用者；操作紀錄一筆寫明取消的日子和拆出來的預約；推播被取消的日子", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01", "一號車");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-20", "早上到", "2026-12-25");

    const result = await rules.commands.adminCancelReservation(systemAdmin, r.id, { from: "2026-12-22", to: "2026-12-23" });
    if (!result.ok) throw new Error(result.error.message);

    expect(await segments(ming)).toEqual([
      ["2026-12-20", "2026-12-23", "A-01", "北廠", { from: "2026-12-20", to: "2026-12-21" }],
      ["2026-12-24", "2026-12-25", "A-01", "北廠", { from: "2026-12-24", to: "2026-12-25" }],
    ]);
    expect(result.value.split).toEqual(expect.objectContaining({ userId: ming.id, splitFromId: r.id, note: "早上到" }));
    expect(result.notifications).toEqual([
      {
        userId: ming.id,
        kind: "reservation.cancelled_by_manager",
        range: { from: "2026-12-22", to: "2026-12-23" },
        lift: { id: a01.id, serialNumber: a01.serialNumber, name: "一號車", siteName: "北廠" },
        record: { event: "cancelled", reservationIds: [r.id] },
      },
    ]);
    const entries = await rules.queries.listAuditLog({ action: "reservation.cancelled" });
    expect(entries).toHaveLength(1);
    expect(entries[0].summary).toEqual(
      expect.objectContaining({
        startDate: "2026-12-20",
        endDate: "2026-12-25",
        days: { from: "2026-12-22", to: "2026-12-23" },
        splitReservationId: result.value.split?.id,
      }),
    );
  });

  it("取消開頭或結尾幾天不拆段；只能取消有效的日子", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-20", undefined, "2026-12-25");

    await rules.commands.adminCancelReservation(systemAdmin, r.id, { from: "2026-12-24", to: "2026-12-25" });
    await rules.commands.adminCancelReservation(systemAdmin, r.id, { from: "2026-12-20", to: "2026-12-20" });

    expect(await segments(ming)).toEqual([["2026-12-20", "2026-12-25", "A-01", "北廠", { from: "2026-12-21", to: "2026-12-23" }]]);
    expect(await rules.commands.adminCancelReservation(systemAdmin, r.id, { from: "2026-12-23", to: "2026-12-24" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "只能處理這筆預約有效的日子（12/21（一）–12/23（三））" },
    });
  });

  it("改派中間幾天到別的廠區的車：變成三段，中間那段在新車上記成新廠區，前後留在原本的車和廠區；推播含原廠區、原本的車和新廠區、新的車", async () => {
    const boss = await person("陳經理", "manager");
    const ming = await person("王小明");
    const a03 = await lift(north, "3", "三號車");
    const b05 = await lift(south, "5", "五號車");
    const r = await reserveFor(systemAdmin, ming, a03, "2026-12-20", undefined, "2026-12-25");

    const result = await rules.commands.reassignReservation(onPlatform(boss), r.id, b05.id, { from: "2026-12-22", to: "2026-12-23" });
    if (!result.ok) throw new Error(result.error.message);

    expect(await segments(ming)).toEqual([
      ["2026-12-20", "2026-12-21", "3", "北廠", { from: "2026-12-20", to: "2026-12-21" }],
      ["2026-12-22", "2026-12-23", "5", "南廠", { from: "2026-12-22", to: "2026-12-23" }],
      ["2026-12-24", "2026-12-25", "3", "北廠", { from: "2026-12-24", to: "2026-12-25" }],
    ]);
    expect(result.value.reassigned).toEqual(expect.objectContaining({ liftId: b05.id, siteId: south.id, splitFromId: r.id }));
    expect(result.value.split).toEqual(expect.objectContaining({ liftId: a03.id, siteId: north.id, splitFromId: r.id }));
    expect(result.notifications).toEqual([
      {
        userId: ming.id,
        kind: "reservation.reassigned",
        range: { from: "2026-12-22", to: "2026-12-23" },
        from: { id: a03.id, serialNumber: a03.serialNumber, name: "三號車", siteName: "北廠" },
        to: { id: b05.id, serialNumber: b05.serialNumber, name: "五號車", siteName: "南廠" },
        record: { event: "reassigned", reservationIds: [r.id, result.value.reassigned.id] },
      },
    ]);
    const [entry] = await rules.queries.listAuditLog({ action: "reservation.reassigned" });
    expect(entry.summary).toEqual(
      expect.objectContaining({
        days: { from: "2026-12-22", to: "2026-12-23" },
        reassignedReservationId: result.value.reassigned.id,
        splitReservationId: result.value.split?.id,
      }),
    );
    expect(await rules.queries.listAuditLog({ action: "reservation.reassigned" })).toHaveLength(1);
  });

  it("改派其中幾天時可以選的車：那幾天都空著的車，包括別的廠區的車；那幾天有任何一天被預約的車不能選", async () => {
    const ming = await person("王小明");
    const hua = await person("李小華");
    const a03 = await lift(north, "3");
    const a04 = await lift(north, "4");
    const a06 = await lift(north, "6");
    const b05 = await lift(south, "5");
    await reserveFor(systemAdmin, ming, a03, "2026-12-20", undefined, "2026-12-25");
    // 4 號車只有 12/23 被預約；6 號車只有 12/21 被預約（不在改派的日子裡）
    await reserveFor(systemAdmin, hua, a04, "2026-12-23");
    await reserveFor(systemAdmin, hua, a06, "2026-12-21");

    const choices = await rules.queries.availableLiftsForRange({ from: "2026-12-22", to: "2026-12-23" });

    expect(choices.map((c) => `${c.site.name} ${c.lift.code}`)).toEqual(["北廠 6", "南廠 5"]);
    expect(choices.map((c) => c.lift.id)).not.toContain(a03.id);
    expect(choices.map((c) => c.lift.id)).toContain(b05.id);
  });

  it("跨廠區改派其中幾天後，車況表上被改派的那幾天出現在新廠區的車上，其他日子留在原本的車", async () => {
    const ming = await person("王小明");
    const a03 = await lift(north, "3");
    const b05 = await lift(south, "5");
    const r = await reserveFor(systemAdmin, ming, a03, "2026-12-20", undefined, "2026-12-25");
    expect((await rules.commands.reassignReservation(systemAdmin, r.id, b05.id, { from: "2026-12-22", to: "2026-12-23" })).ok).toBe(true);

    const board = await rules.queries.board(now);
    const held = (liftId: number) =>
      board.rows.find((row) => row.lift.id === liftId)!.cells.filter((c) => c.reservation?.userId === ming.id).map((c) => c.date);
    expect(held(a03.id)).toEqual(["2026-12-20", "2026-12-21", "2026-12-24", "2026-12-25"]);
    expect(held(b05.id)).toEqual(["2026-12-22", "2026-12-23"]);
    expect(board.rows.find((row) => row.lift.id === b05.id)!.site.name).toBe("南廠");
    const south05 = await rules.queries.board(now, { siteId: south.id });
    expect(south05.rows.map((row) => row.lift.code)).toEqual(["5"]);
    expect(south05.rows[0].cells.filter((c) => c.state === "reserved").map((c) => c.date)).toEqual(["2026-12-22", "2026-12-23"]);
  });

  it("改派開頭幾天：變成兩段，原本那筆留下後面的日子", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-20", undefined, "2026-12-25");

    await rules.commands.reassignReservation(systemAdmin, r.id, a02.id, { from: "2026-12-20", to: "2026-12-21" });

    expect(await segments(ming)).toEqual([
      ["2026-12-20", "2026-12-21", "A-02", "北廠", { from: "2026-12-20", to: "2026-12-21" }],
      ["2026-12-22", "2026-12-25", "A-01", "北廠", { from: "2026-12-22", to: "2026-12-25" }],
    ]);
    expect((await store.reservations.findById(r.id))?.startDate).toBe("2026-12-22");
  });

  it("整段改派時預約編號不變，每一天都換到新車", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const b01 = await lift(south, "B-01");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-20", undefined, "2026-12-22");

    const result = await rules.commands.reassignReservation(systemAdmin, r.id, b01.id);

    expect(result.ok && result.value.reassigned.id).toBe(r.id);
    expect(await segments(ming)).toEqual([["2026-12-20", "2026-12-22", "B-01", "南廠", { from: "2026-12-20", to: "2026-12-22" }]]);
  });

  it("改派目標車在那幾天有任何一天被預約時，整個改派不成立，什麼都不變", async () => {
    const ming = await person("王小明");
    const hua = await person("李小華");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-20", undefined, "2026-12-25");
    await reserveFor(systemAdmin, hua, a02, "2026-12-23");

    const result = await rules.commands.reassignReservation(systemAdmin, r.id, a02.id, { from: "2026-12-21", to: "2026-12-24" });

    expect(result).toEqual({
      ok: false,
      error: { code: "lift_taken", message: `自走車 北廠 ${a02.serialNumber} 在 12/23（三）已被李小華預約，請改選別台或換日期`, blockedDates: ["2026-12-23"] },
    });
    expect(await segments(ming)).toEqual([["2026-12-20", "2026-12-25", "A-01", "北廠", { from: "2026-12-20", to: "2026-12-25" }]]);
    expect(await rules.queries.listAuditLog({ action: "reservation.reassigned" })).toEqual([]);
  });

  it("只有管理者以上能取消或改派其中幾天：角色為使用者的人在平台上、管理者在聊天室裡都不行，預約不變", async () => {
    const ming = await person("王小明");
    const boss = await person("陳經理", "manager");
    const a01 = await lift(north, "A-01");
    const b01 = await lift(south, "B-01");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-20", undefined, "2026-12-25");
    const days = { from: "2026-12-22", to: "2026-12-23" };

    for (const ctx of [onPlatform(ming), inChat(boss)]) {
      expect(await rules.commands.adminCancelReservation(ctx, r.id, days)).toMatchObject({ ok: false, error: { code: "forbidden" } });
      expect(await rules.commands.reassignReservation(ctx, r.id, b01.id, days)).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    expect(await segments(ming)).toEqual([["2026-12-20", "2026-12-25", "A-01", "北廠", { from: "2026-12-20", to: "2026-12-25" }]]);
  });

  it("本月和累計的預約天數不計提早結束釋出的日子", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    // 12/14 – 12/18，今天 12/15 提早結束：只算 12/14、12/15
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-14", undefined, "2026-12-18");
    expect((await rules.commands.endReservationEarly(inChat(ming), r.id)).ok).toBe(true);

    expect(await rules.queries.reservationDayCounts(now)).toEqual({ [ming.id]: { thisMonth: 2, total: 2 } });
  });

  it("本月和累計的預約天數只算有效的日子", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const r = await reserveFor(systemAdmin, ming, a01, "2026-12-28", undefined, "2027-01-03");
    await rules.commands.adminCancelReservation(systemAdmin, r.id, { from: "2026-12-30", to: "2026-12-31" });
    const old = await reserveFor(systemAdmin, ming, a01, "2026-11-01", undefined, "2026-11-02");
    await rules.commands.adminCancelReservation(systemAdmin, old.id);

    expect(await rules.queries.reservationDayCounts(now)).toEqual({ [ming.id]: { thisMonth: 2, total: 5 } });
  });
});

describe("推播清單", () => {
  const a01 = { id: 1, serialNumber: "19827", name: "一號車" };
  const b02 = { id: 2, serialNumber: "20311", name: "二號車" };
  const northSite: Site = { id: 10, name: "北廠", status: "active" };
  const southSite: Site = { id: 11, name: "南廠", status: "active" };

  it("取消：通知預約的使用者本人一則，寫出日期和自走車", () => {
    expect(managerCancelNotifications({ id: 5, userId: 7 }, { from: "2026-12-16", to: "2026-12-16" }, a01, northSite)).toEqual([
      { userId: 7, kind: "reservation.cancelled_by_manager", range: { from: "2026-12-16", to: "2026-12-16" }, lift: { ...a01, siteName: "北廠" }, record: { event: "cancelled", reservationIds: [5] } },
    ]);
  });

  it("改派：通知預約的使用者本人一則，含原本和新的車（出廠序號）", () => {
    expect(reassignNotifications({ id: 5, userId: 7 }, { id: 6 }, { from: "2026-12-16", to: "2026-12-16" }, { lift: a01, site: northSite }, { lift: b02, site: southSite })).toEqual([
      {
        userId: 7,
        kind: "reservation.reassigned",
        range: { from: "2026-12-16", to: "2026-12-16" },
        from: { ...a01, siteName: "北廠" },
        to: { ...b02, siteName: "南廠" },
        record: { event: "reassigned", reservationIds: [5, 6] },
      },
    ]);
  });

  it("管理者處理的是自己的預約時，照樣通知本人一則（#190）", async () => {
    const boss = await person("陳經理", "manager");
    const a = await lift(north, "A-01");
    const r = await reserveFor(systemAdmin, boss, a, "2026-12-20");

    const moved = await rules.commands.reassignReservation(onPlatform(boss), r.id, (await lift(south, "B-01")).id);
    const cancelled = await rules.commands.adminCancelReservation(onPlatform(boss), r.id);

    expect(moved).toMatchObject({ ok: true, notifications: [{ userId: boss.id, kind: "reservation.reassigned" }] });
    expect(cancelled).toMatchObject({ ok: true, notifications: [{ userId: boss.id, kind: "reservation.cancelled_by_manager" }] });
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

  it("沒有條件時列出全部預約（含已取消）；附上自走車、廠區、預約人、建立和取消的人，以及備註", async () => {
    const { m1, h1, m2, h2, a01 } = await setup();

    const { rows, truncated } = await rules.queries.reservationList();

    expect(truncated).toBe(false);
    // 同時建立，預約編號大的排前面
    expect(ids(rows)).toEqual([h2.id, m2.id, h1.id, m1.id]);
    expect(rows[3]).toEqual({
      reservation: expect.objectContaining({ note: "早上到", status: "active" }),
      lift: a01,
      site: north,
      userName: "王小明",
      origin: "created",
      createdByName: "系統管理員",
      cancelledByName: null,
      lastNotification: null,
      reassignments: { moved: [], movedOut: [] },
    });
    expect(rows[2].createdByName).toBe("陳經理");
    expect(rows[0]).toEqual(expect.objectContaining({ reservation: expect.objectContaining({ status: "cancelled" }), cancelledByName: "陳經理" }));
  });

  it("依日期範圍（含頭尾）、廠區、自走車、使用者篩選；多個條件要全部符合", async () => {
    const { ming, hua, a01, b01, m1, h1, m2, h2 } = await setup();

    expect(ids((await rules.queries.reservationList({ from: "2026-12-15", to: "2026-12-16" })).rows)).toEqual([h2.id, m2.id, h1.id]);
    expect(ids((await rules.queries.reservationList({ siteId: north.id })).rows)).toEqual([h2.id, m1.id]);
    expect(ids((await rules.queries.reservationList({ liftId: b01.id })).rows)).toEqual([m2.id, h1.id]);
    expect(ids((await rules.queries.reservationList({ userId: ming.id })).rows)).toEqual([m2.id, m1.id]);
    expect(ids((await rules.queries.reservationList({ userId: hua.id, liftId: a01.id })).rows)).toEqual([h2.id]);
  });

  it("廠區篩選依預約當時的廠區：改派到別的廠區後，歸到新的廠區", async () => {
    const { m1 } = await setup();
    const b09 = await lift(south, "B-09");
    await rules.commands.reassignReservation(systemAdmin, m1.id, b09.id);

    expect(ids((await rules.queries.reservationList({ siteId: north.id })).rows)).not.toContain(m1.id);
    expect(ids((await rules.queries.reservationList({ siteId: south.id })).rows)).toContain(m1.id);
  });

  it("日期範圍篩選列出和範圍有重疊的一段預約，附上有效天數；提早結束的預約標示為提早結束", async () => {
    const ming = await person("王小明");
    const hua = await person("李小華");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    // 12/14（一）– 12/18（五）：今天 12/15 提早結束，12/16 起釋出
    const ended = await reserveFor(systemAdmin, ming, a01, "2026-12-14", undefined, "2026-12-18");
    expect((await rules.commands.endReservationEarly(inChat(ming), ended.id)).ok).toBe(true);
    const later = await reserveFor(systemAdmin, hua, a02, "2026-12-17", undefined, "2026-12-22");
    const outside = await reserveFor(systemAdmin, hua, a02, "2026-12-24", undefined, "2026-12-25");

    const { rows } = await rules.queries.reservationList({ from: "2026-12-18", to: "2026-12-20" });

    expect(ids(rows)).toEqual([later.id, ended.id]);
    expect(ids(rows)).not.toContain(outside.id);
    expect(rows.map((r) => [r.reservation.status, r.reservation.endedEarly, r.reservation.activeDays, r.reservation.activeRange])).toEqual([
      ["active", false, 6, { from: "2026-12-17", to: "2026-12-22" }],
      ["active", true, 2, { from: "2026-12-14", to: "2026-12-15" }],
    ]);
  });

  it("跨廠區改派其中幾天後，被改派的那幾天在新廠區的列表裡，前後的日子留在原本的廠區", async () => {
    const ming = await person("王小明");
    const a03 = await lift(north, "3");
    const b05 = await lift(south, "5");
    const r = await reserveFor(systemAdmin, ming, a03, "2026-12-20", undefined, "2026-12-25");
    expect((await rules.commands.reassignReservation(systemAdmin, r.id, b05.id, { from: "2026-12-22", to: "2026-12-23" })).ok).toBe(true);

    const ranges = async (siteId: number) =>
      (await rules.queries.reservationList({ siteId })).rows.map((row) => [row.site.name, row.lift.code, row.reservation.activeRange]);
    expect(await ranges(south.id)).toEqual([["南廠", "5", { from: "2026-12-22", to: "2026-12-23" }]]);
    // 拆出來的後段是新的預約，排在留下來的前段前面
    expect(await ranges(north.id)).toEqual([
      ["北廠", "3", { from: "2026-12-24", to: "2026-12-25" }],
      ["北廠", "3", { from: "2026-12-20", to: "2026-12-21" }],
    ]);
  });

  it("格式不對的日期忽略", async () => {
    await setup();

    expect((await rules.queries.reservationList({ from: "not-a-date" })).rows).toHaveLength(4);
  });

  it("依建立時間由新到舊排：開始日較晚但較新建立的預約排在前面", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const early = await reserveFor(systemAdmin, ming, a01, "2026-12-16");
    const late = await reserveFor(systemAdmin, ming, a01, "2026-12-28");
    const newer = await reserveFor(later(1), ming, a01, "2026-12-20");

    expect(ids((await rules.queries.reservationList()).rows)).toEqual([newer.id, late.id, early.id]);
  });

  it("已取消的預約照建立時間排，不沉到最下面", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const older = await reserveFor(systemAdmin, ming, a01, "2026-12-16");
    const cancelled = await reserveFor(later(1), ming, a01, "2026-12-18");
    const newest = await reserveFor(later(2), ming, a01, "2026-12-20");
    expect((await rules.commands.adminCancelReservation(later(3), cancelled.id)).ok).toBe(true);

    const { rows } = await rules.queries.reservationList();

    expect(ids(rows)).toEqual([newest.id, cancelled.id, older.id]);
    expect(rows[1].reservation.status).toBe("cancelled");
  });

  it("改派一段預約其中幾天之後，拆出來的段落排在最前面，留下來的那段維持原本的位置", async () => {
    const ming = await person("王小明");
    const hua = await person("李小華");
    const a03 = await lift(north, "3");
    const b05 = await lift(south, "5");
    const r = await reserveFor(systemAdmin, ming, a03, "2026-12-20", undefined, "2026-12-25");
    const other = await reserveFor(later(1), hua, b05, "2026-12-16");
    expect((await rules.commands.reassignReservation(later(2), r.id, b05.id, { from: "2026-12-24", to: "2026-12-25" })).ok).toBe(true);

    const { rows } = await rules.queries.reservationList();

    expect(rows.map((row) => [row.reservation.id, row.lift.code, row.reservation.activeRange])).toEqual([
      [expect.any(Number), "5", { from: "2026-12-24", to: "2026-12-25" }],
      [other.id, "5", { from: "2026-12-16", to: "2026-12-16" }],
      [r.id, "3", { from: "2026-12-20", to: "2026-12-23" }],
    ]);
  });

  it("超過一次能列出的筆數時，留下最新建立的那些並標示 truncated", async () => {
    const ming = await person("王小明");
    const a01 = await lift(north, "A-01");
    const inserted: number[] = [];
    for (let i = 0; i <= RESERVATION_LIST_PAGE_SIZE; i++) {
      const date = new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
      // 開始日越晚的越晚建立：最新建立的那筆開始日最晚，依開始日排會被截掉
      const createdAt = new Date(now.getTime() - (RESERVATION_LIST_PAGE_SIZE - i) * 60_000);
      const r = await store.reservations.insert({ startDate: date, endDate: date, liftId: a01.id, siteId: north.id, liftCode: "A-01", liftSerialNumber: a01.serialNumber, userId: ming.id, createdAt, createdBy: systemAdmin.actor });
      inserted.push(r.id);
    }

    const { rows, truncated } = await rules.queries.reservationList();

    expect(rows).toHaveLength(RESERVATION_LIST_PAGE_SIZE);
    expect(truncated).toBe(true);
    expect(ids(rows)[0]).toBe(inserted[RESERVATION_LIST_PAGE_SIZE]);
    expect(ids(rows)).not.toContain(inserted[0]);
  });
});
