import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import type { Store } from "./store";
import { createReservationRules, liftStatusNotifications, type ReservationRules } from "./rules";
import type { CommandContext, Lift, Reservation, Site, User } from "./types";
import { testSerialNumber } from "@/reservation/test-serial";

// 台灣時間 2026-12-13（日）早上 9 點
const before = new Date("2026-12-13T09:00:00+08:00");
// 台灣時間 2026-12-15（二）早上 8 點：管理者把車設成維修中或除役的時間
const now = new Date("2026-12-15T08:00:00+08:00");
const adminAt = (at: Date): CommandContext => ({ actor: { type: "admin", adminId: 1 }, now: at });
const admin = adminAt(now);

let store: Store;
let rules: ReservationRules;
let siteId: number;

beforeEach(async () => {
  store = createMemoryStore();
  rules = createReservationRules(store);
  siteId = (await store.sites.insert({ name: "北廠", status: "active" })).id;
});

async function lift(code: string, name = `${code} 號車`): Promise<Lift> {
  const result = await rules.commands.createLift(adminAt(before), { siteId, serialNumber: testSerialNumber(), code, name, note: "" });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

async function user(name: string): Promise<User> {
  const result = await rules.commands.registerUser({ now: before }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  const activated = await rules.commands.activateUser(adminAt(before), result.value.id);
  if (!activated.ok) throw new Error(`setup failed: ${activated.error.message}`);
  return activated.value;
}

const as = (u: User, at: Date = before): CommandContext => ({ actor: { type: "user", userId: u.id }, now: at });

async function reserve(u: User, l: Lift, date: string, at: Date = before): Promise<Reservation> {
  const result = await rules.commands.reserve(as(u, at), { liftId: l.id, startDate: date, endDate: date });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

/**
 * A-01 上有：王小明 12/14（昨天，已過去）、12/15（今天）、12/20；李小華 12/16、12/17（已自行取消）；
 * B-01 上有李小華 12/15（別台車，不受影響）。
 */
async function setup() {
  const a01 = await lift("A-01", "一號車");
  const b01 = await lift("B-01", "二號車");
  const ming = await user("王小明");
  const hua = await user("李小華");
  const past = await reserve(ming, a01, "2026-12-14");
  const today = await reserve(ming, a01, "2026-12-15");
  const later = await reserve(ming, a01, "2026-12-20");
  const huaDay = await reserve(hua, a01, "2026-12-16");
  const selfCancelled = await reserve(hua, a01, "2026-12-17");
  await rules.commands.cancelReservation(as(hua), selfCancelled.id);
  const otherLift = await reserve(hua, b01, "2026-12-15");
  return { a01, b01, ming, hua, past, today, later, huaDay, selfCancelled, otherLift };
}

describe("設成維修中", () => {
  it("同一個交易中取消這台車今天以後的有效預約；過去的、別台車的不受影響", async () => {
    const { a01, past, today, later, huaDay, otherLift } = await setup();

    const result = await rules.commands.setLiftStatus(admin, a01.id, "maintenance");

    expect(result.ok).toBe(true);
    for (const r of [today, later, huaDay]) {
      expect(await store.reservations.findById(r.id)).toEqual(
        expect.objectContaining({ status: "cancelled", cancelledAt: now, cancelledBy: { type: "admin", adminId: 1 } }),
      );
    }
    expect((await store.reservations.findById(past.id))?.status).toBe("active");
    expect((await store.reservations.findById(otherLift.id))?.status).toBe("active");
    expect(await rules.queries.findLift(a01.id)).toEqual(expect.objectContaining({ status: "maintenance" }));
  });

  it("回傳受影響的預約清單，依日期排序並附上預約人，給管理者改派", async () => {
    const { a01, ming, hua, today, later, huaDay } = await setup();

    const result = await rules.commands.setLiftStatus(admin, a01.id, "maintenance");
    if (!result.ok) throw new Error("failed");

    expect(result.value.lift).toEqual(expect.objectContaining({ id: a01.id, status: "maintenance" }));
    expect(result.value.cancelled.map((c) => [c.reservation.id, c.days.from, c.reservation.userId, c.reservation.userName, c.reservation.status])).toEqual([
      [today.id, "2026-12-15", ming.id, "王小明", "cancelled"],
      [huaDay.id, "2026-12-16", hua.id, "李小華", "cancelled"],
      [later.id, "2026-12-20", ming.id, "王小明", "cancelled"],
    ]);
  });

  it("每位受影響的使用者各一則推播，列出他被取消的日期", async () => {
    const { a01, ming, hua, today, later, huaDay } = await setup();

    const result = await rules.commands.setLiftStatus(admin, a01.id, "maintenance");
    if (!result.ok) throw new Error("failed");

    const liftRef = { id: a01.id, serialNumber: a01.serialNumber, name: "一號車", siteName: "北廠" };
    expect(result.notifications).toEqual([
      { userId: ming.id, kind: "reservation.cancelled_by_lift", lift: liftRef, cause: "maintenance", dates: ["2026-12-15", "2026-12-20"], record: { event: "cancelled", reservationIds: [today.id, later.id] } },
      { userId: hua.id, kind: "reservation.cancelled_by_lift", lift: liftRef, cause: "maintenance", dates: ["2026-12-16"], record: { event: "cancelled", reservationIds: [huaDay.id] } },
    ]);
  });

  it("狀態變更和每筆連帶取消都寫入操作紀錄", async () => {
    const { a01, ming, hua, today, later, huaDay } = await setup();
    const auditBefore = (await rules.queries.listAuditLog()).length;

    await rules.commands.setLiftStatus(admin, a01.id, "maintenance");

    const entries = (await rules.queries.listAuditLog()).slice(0, -auditBefore);
    expect(entries).toHaveLength(4);
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          occurredAt: now,
          actor: { type: "admin", adminId: 1 },
          action: "lift.maintenance_started",
          target: { type: "lift", id: a01.id },
          summary: { siteId, code: "A-01", serialNumber: a01.serialNumber, before: "available", after: "maintenance", cancelledReservationIds: [today.id, huaDay.id, later.id] },
        }),
        ...[
          [today, ming],
          [huaDay, hua],
          [later, ming],
        ].map(([r, u]) =>
          expect.objectContaining({
            occurredAt: now,
            actor: { type: "admin", adminId: 1 },
            action: "reservation.cancelled",
            target: { type: "reservation", id: r.id },
            summary: {
              startDate: (r as Reservation).startDate,
              endDate: (r as Reservation).endDate,
              liftId: a01.id,
              liftCode: "A-01",
              liftSerialNumber: a01.serialNumber,
              siteId,
              siteName: "北廠",
              userId: u.id,
              userName: (u as User).name,
              days: { from: (r as Reservation).startDate, to: (r as Reservation).endDate },
              reason: "lift.maintenance_started",
            },
          }),
        ),
      ]),
    );
  });

  it("沒有預約時只改狀態，不推播", async () => {
    const a01 = await lift("A-01");

    const result = await rules.commands.setLiftStatus(admin, a01.id, "maintenance");

    expect(result).toEqual({
      ok: true,
      value: { lift: expect.objectContaining({ status: "maintenance" }), cancelled: [] },
      notifications: [],
    });
  });

  it("維修中的車不能被預約，車況顯示維修中，也不在可預約清單中", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    await rules.commands.setLiftStatus(admin, a01.id, "maintenance");

    expect(await rules.commands.reserve(as(ming, now), { liftId: a01.id, startDate: "2026-12-16", endDate: "2026-12-16" })).toEqual({
      ok: false,
      error: { code: "lift_unavailable", message: `自走車 北廠 ${a01.serialNumber} 維修中，不能預約` },
    });
    expect((await rules.queries.dayStatus("2026-12-16")).map((d) => [d.lift.code, d.state])).toEqual([["A-01", "maintenance"]]);
    expect(await rules.queries.availableLifts("2026-12-16")).toEqual([]);
  });
});

describe("解除維修中", () => {
  it("重新開放預約；之前被取消的預約維持已取消，也不推播", async () => {
    const { a01, ming, today, later } = await setup();
    await rules.commands.setLiftStatus(admin, a01.id, "maintenance");

    const result = await rules.commands.setLiftStatus(admin, a01.id, "available");

    expect(result).toEqual({
      ok: true,
      value: { lift: expect.objectContaining({ status: "available" }), cancelled: [] },
      notifications: [],
    });
    expect((await store.reservations.findById(today.id))?.status).toBe("cancelled");
    expect((await store.reservations.findById(later.id))?.status).toBe("cancelled");
    expect((await rules.commands.reserve(as(ming, now), { liftId: a01.id, startDate: "2026-12-21", endDate: "2026-12-21" })).ok).toBe(true);
  });

  it("寫入一筆解除維修中的操作紀錄", async () => {
    const a01 = await lift("A-01");
    await rules.commands.setLiftStatus(admin, a01.id, "maintenance");

    await rules.commands.setLiftStatus(admin, a01.id, "available");

    expect((await rules.queries.listAuditLog())[0]).toEqual(
      expect.objectContaining({
        action: "lift.maintenance_ended",
        target: { type: "lift", id: a01.id },
        summary: { siteId, code: "A-01", serialNumber: a01.serialNumber, before: "maintenance", after: "available", cancelledReservationIds: [] },
      }),
    );
  });
});

describe("除役", () => {
  it("取消今天以後的有效預約並推播，操作紀錄記為除役", async () => {
    const { a01, ming, hua, past, huaDay } = await setup();

    const result = await rules.commands.setLiftStatus(admin, a01.id, "retired");
    if (!result.ok) throw new Error("failed");

    expect(result.value.cancelled).toHaveLength(3);
    expect(result.notifications.map((n) => [n.userId, n.kind === "reservation.cancelled_by_lift" && n.cause])).toEqual([
      [ming.id, "retired"],
      [hua.id, "retired"],
    ]);
    const log = await rules.queries.listAuditLog();
    expect(log.find((e) => e.action === "lift.retired")).toEqual(
      expect.objectContaining({ summary: expect.objectContaining({ before: "available", after: "retired" }) }),
    );
    expect(log.find((e) => e.target.type === "reservation" && e.target.id === huaDay.id && e.action === "reservation.cancelled")).toEqual(
      expect.objectContaining({ summary: expect.objectContaining({ reason: "lift.retired" }) }),
    );
    expect((await store.reservations.findById(past.id))?.status).toBe("active");
  });

  it("維修中的車也可以除役", async () => {
    const a01 = await lift("A-01");
    await rules.commands.setLiftStatus(admin, a01.id, "maintenance");

    const result = await rules.commands.setLiftStatus(admin, a01.id, "retired");

    expect(result.ok && result.value.lift.status).toBe("retired");
  });

  it("除役的車不出現在車況和今天起的車況表上，但仍然查得到，過去的預約和操作紀錄也都保留", async () => {
    const { a01, past } = await setup();

    await rules.commands.setLiftStatus(admin, a01.id, "retired");

    expect((await rules.queries.dayStatus("2026-12-16")).map((d) => d.lift.code)).toEqual(["B-01"]);
    expect((await rules.queries.board(now)).rows.map((r) => r.lift.code)).toEqual(["B-01"]);
    expect(await rules.queries.findLift(a01.id)).toEqual(expect.objectContaining({ code: "A-01", status: "retired" }));
    expect((await rules.queries.listLifts()).map((l) => l.code)).toEqual(["A-01", "B-01"]);
    expect(await store.reservations.findById(past.id)).toEqual(expect.objectContaining({ status: "active", liftId: a01.id }));
    const log = await rules.queries.listAuditLog();
    expect(log.some((e) => e.action === "reservation.created" && e.target.id === past.id)).toBe(true);
    expect(log.some((e) => e.action === "lift.created" && e.target.id === a01.id)).toBe(true);
  });

  it("已除役的車不能再變更狀態，也不寫入操作紀錄", async () => {
    const a01 = await lift("A-01");
    await rules.commands.setLiftStatus(admin, a01.id, "retired");
    const count = (await rules.queries.listAuditLog()).length;

    for (const status of ["available", "maintenance", "retired"] as const) {
      expect(await rules.commands.setLiftStatus(admin, a01.id, status)).toEqual({
        ok: false,
        error: { code: "lift_retired", message: `自走車 北廠 ${a01.serialNumber} 已除役，不能再變更狀態` },
      });
    }
    expect(await rules.queries.listAuditLog()).toHaveLength(count);
  });
});

describe("設定狀態的檢查", () => {
  it("狀態沒有改變時拒絕，不寫入操作紀錄", async () => {
    const a01 = await lift("A-01");
    await rules.commands.setLiftStatus(admin, a01.id, "maintenance");
    const count = (await rules.queries.listAuditLog()).length;

    expect(await rules.commands.setLiftStatus(admin, a01.id, "maintenance")).toEqual({
      ok: false,
      error: { code: "lift_status_unchanged", message: `自走車 北廠 ${a01.serialNumber} 已經是維修中` },
    });
    expect(await rules.queries.listAuditLog()).toHaveLength(count);
  });

  it("找不到自走車時拒絕", async () => {
    expect(await rules.commands.setLiftStatus(admin, 999, "maintenance")).toEqual({
      ok: false,
      error: { code: "lift_not_found", message: "找不到這台自走車" },
    });
  });

  it("使用者不能設定自走車狀態，預約也不受影響", async () => {
    const { a01, ming, today } = await setup();

    expect(await rules.commands.setLiftStatus(as(ming, now), a01.id, "maintenance")).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有管理者可以執行這個動作" },
    });
    expect((await rules.queries.findLift(a01.id))?.status).toBe("available");
    expect((await store.reservations.findById(today.id))?.status).toBe("active");
  });

  it("不認得的狀態值會被拒絕", async () => {
    const a01 = await lift("A-01");

    expect(await rules.commands.setLiftStatus(admin, a01.id, "broken" as never)).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "自走車狀態不正確" },
    });
  });

  it("今天以後以台灣時間判斷：UTC 還是前一天時，台灣的今天的預約也會被取消", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-14");

    // 2026-12-13T16:30Z 是台灣時間 12/14 00:30
    await rules.commands.setLiftStatus(adminAt(new Date("2026-12-13T16:30:00Z")), a01.id, "maintenance");

    expect((await store.reservations.findById(r.id))?.status).toBe("cancelled");
  });
});

describe("推播清單（liftStatusNotifications）", () => {
  const a01: Lift = { id: 7, siteId: 3, serialNumber: "SN-7", code: "A-01", name: "一號車", note: "x", status: "maintenance" };
  const north: Site = { id: 3, name: "北廠", status: "active" };

  it("同一位使用者的多筆合成一則，日期依先後排序，記在每一筆預約（跨好幾天的只記一次）；使用者依最早的日期排序", () => {
    const notifications = liftStatusNotifications(a01, north, "maintenance", [
      { reservationId: 12, userId: 2, date: "2026-12-20" },
      { reservationId: 11, userId: 1, date: "2026-12-18" },
      { reservationId: 11, userId: 1, date: "2026-12-19" },
      { reservationId: 10, userId: 2, date: "2026-12-16" },
    ]);

    expect(notifications).toEqual([
      { userId: 2, kind: "reservation.cancelled_by_lift", lift: { id: 7, serialNumber: "SN-7", name: "一號車", siteName: "北廠" }, cause: "maintenance", dates: ["2026-12-16", "2026-12-20"], record: { event: "cancelled", reservationIds: [10, 12] } },
      { userId: 1, kind: "reservation.cancelled_by_lift", lift: { id: 7, serialNumber: "SN-7", name: "一號車", siteName: "北廠" }, cause: "maintenance", dates: ["2026-12-18", "2026-12-19"], record: { event: "cancelled", reservationIds: [11] } },
    ]);
  });

  it("沒有被取消的預約時，沒有通知", () => {
    expect(liftStatusNotifications(a01, north, "retired", [])).toEqual([]);
  });
});

describe("今天以後的預約筆數", () => {
  it("每台車台灣時間今天以後的有效預約筆數；過去的和已取消的不算", async () => {
    const { a01, b01 } = await setup();

    expect(await rules.queries.upcomingReservationCounts(now)).toEqual({ [a01.id]: 3, [b01.id]: 1 });
    await rules.commands.setLiftStatus(admin, a01.id, "maintenance");
    expect(await rules.queries.upcomingReservationCounts(now)).toEqual({ [b01.id]: 1 });
  });
});

describe("一段日期的預約遇到維修中、除役", () => {
  it.each([
    ["maintenance", "maintenance"],
    ["retired", "retired"],
  ] as const)("設成 %s：進行中的預約保留過去的日子、今天起取消；還沒開始的整段取消；推播受影響的使用者和被取消的日子", async (status, reason) => {
    const a01 = await lift("A-01", "一號車");
    const ming = await user("王小明");
    const hua = await user("李小華");
    // 今天是 12/15：王小明 12/13–12/17 進行中，李小華 12/18–12/19 還沒開始
    const ongoing = await rules.commands.adminReserve(admin, { userId: ming.id, liftId: a01.id, startDate: "2026-12-13", endDate: "2026-12-17" });
    const upcoming = await rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-18", endDate: "2026-12-19" });
    if (!ongoing.ok || !upcoming.ok) throw new Error("setup failed");

    const result = await rules.commands.setLiftStatus(admin, a01.id, status);
    if (!result.ok) throw new Error(result.error.message);

    expect(result.value.cancelled.map((c) => [c.reservation.id, c.days])).toEqual([
      [ongoing.value.id, { from: "2026-12-15", to: "2026-12-17" }],
      [upcoming.value.id, { from: "2026-12-18", to: "2026-12-19" }],
    ]);
    expect(await store.reservations.findById(ongoing.value.id)).toEqual(
      expect.objectContaining({ status: "active", activeRange: { from: "2026-12-13", to: "2026-12-14" } }),
    );
    expect((await store.reservations.days(ongoing.value.id)).map((d) => d.cancelReason)).toEqual([null, null, reason, reason, reason]);
    expect((await store.reservations.findById(upcoming.value.id))?.status).toBe("cancelled");
    const liftRef = { id: a01.id, serialNumber: a01.serialNumber, name: "一號車", siteName: "北廠" };
    expect(result.notifications).toEqual([
      { userId: ming.id, kind: "reservation.cancelled_by_lift", lift: liftRef, cause: status, dates: ["2026-12-15", "2026-12-16", "2026-12-17"], record: { event: "cancelled", reservationIds: [ongoing.value.id] } },
      { userId: hua.id, kind: "reservation.cancelled_by_lift", lift: liftRef, cause: status, dates: ["2026-12-18", "2026-12-19"], record: { event: "cancelled", reservationIds: [upcoming.value.id] } },
    ]);
    // 每筆受影響的預約各寫一筆取消紀錄，寫明被取消的日子
    const cancelled = await rules.queries.listAuditLog({ action: "reservation.cancelled" });
    expect(cancelled.map((e) => [e.target.id, (e.summary as { days: unknown }).days])).toEqual(
      expect.arrayContaining([
        [ongoing.value.id, { from: "2026-12-15", to: "2026-12-17" }],
        [upcoming.value.id, { from: "2026-12-18", to: "2026-12-19" }],
      ]),
    );
    expect(cancelled).toHaveLength(2);
  });
});
