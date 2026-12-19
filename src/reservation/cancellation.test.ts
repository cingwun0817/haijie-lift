import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { CommandContext, Lift, Reservation, User } from "./types";
import { testSerialNumber } from "@/reservation/test-serial";

// 台灣時間 2026-12-13（日）早上 9 點
const now = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

let rules: ReservationRules;

beforeEach(() => {
  rules = createReservationRules(createMemoryStore());
});

/** 測試用的廠區「北廠」：第一次用到時建立 */
async function siteId(): Promise<number> {
  const [existing] = await rules.queries.listSites();
  if (existing) return existing.id;
  const created = await rules.commands.createSite(admin, { name: "北廠" });
  if (!created.ok) throw new Error(`setup failed: ${created.error.message}`);
  return created.value.id;
}

async function lift(code: string, name = `${code} 名稱`): Promise<Lift> {
  const result = await rules.commands.createLift(admin, { siteId: await siteId(), serialNumber: testSerialNumber(), code, name, note: "" });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

async function user(name: string): Promise<User> {
  const result = await rules.commands.registerUser({ now }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  const activated = await rules.commands.activateUser(admin, result.value.id);
  if (!activated.ok) throw new Error(`setup failed: ${activated.error.message}`);
  return activated.value;
}

const as = (u: User, at: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, now: at });

async function reserve(u: User, l: Lift, date: string, endDate = date, at: Date = now): Promise<Reservation> {
  const result = await rules.commands.reserve(as(u, at), { liftId: l.id, startDate: date, endDate });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

describe("使用者取消自己的預約", () => {
  it("取消後預約仍然保留，標示為已取消，記下取消的時間和人", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-14");

    const result = await rules.commands.cancelReservation(as(ming), r.id);

    expect(result).toEqual({
      ok: true,
      value: {
        ...r,
        status: "cancelled",
        activeRange: null,
        activeDays: 0,
        cancelledAt: now,
        cancelledBy: { type: "user", userId: ming.id },
      },
      notifications: [],
    });
  });

  it("取消會寫入操作紀錄", async () => {
    const a01 = await lift("A-01", "一號車");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-14");

    await rules.commands.cancelReservation(as(ming), r.id);

    expect((await rules.queries.listAuditLog())[0]).toEqual(
      expect.objectContaining({
        occurredAt: now,
        actor: { type: "user", userId: ming.id },
        action: "reservation.cancelled",
        target: { type: "reservation", id: r.id },
        summary: {
          startDate: "2026-12-14",
          endDate: "2026-12-14",
          liftId: a01.id,
          liftCode: "A-01",
          liftSerialNumber: a01.serialNumber,
          siteId: a01.siteId,
          siteName: "北廠",
          userId: ming.id,
          userName: "王小明",
          days: { from: "2026-12-14", to: "2026-12-14" },
        },
      }),
    );
  });

  it("取消後，那台自走車那一天又能被預約，取消的人也能再預約同一天", async () => {
    const a01 = await lift("A-01");
    const b01 = await lift("B-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const r = await reserve(ming, a01, "2026-12-14");

    await rules.commands.cancelReservation(as(ming), r.id);

    expect((await rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" })).ok).toBe(true);
    expect((await rules.commands.reserve(as(ming), { liftId: b01.id, startDate: "2026-12-14", endDate: "2026-12-14" })).ok).toBe(true);
    expect((await rules.queries.dayStatus("2026-12-14"))[0].reservation?.userName).toBe("李小華");
  });
});

describe("取消期限：預約日前一天 23:59（Asia/Taipei）", () => {
  const deadlinePassed = {
    code: "cancel_deadline_passed",
    message: "預約當天不能取消，如需更改請聯絡管理者",
  };

  it("前一天 23:59:59.999 還可以取消", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-14");
    const lastMoment = new Date("2026-12-13T23:59:59.999+08:00");

    expect((await rules.commands.cancelReservation(as(ming, lastMoment), r.id)).ok).toBe(true);
  });

  it("當天 00:00 以後被拒絕，預約維持有效", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-14");
    const midnight = new Date("2026-12-13T16:00:00.000Z"); // 台灣 12/14 00:00

    expect(await rules.commands.cancelReservation(as(ming, midnight), r.id)).toEqual({
      ok: false,
      error: deadlinePassed,
    });
    expect((await rules.queries.dayStatus("2026-12-14"))[0].state).toBe("reserved");
    expect(await rules.queries.listAuditLog()).not.toContainEqual(
      expect.objectContaining({ action: "reservation.cancelled" }),
    );
  });

  it("今天的預約不能取消", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-13");

    expect(await rules.commands.cancelReservation(as(ming), r.id)).toEqual({ ok: false, error: deadlinePassed });
  });
});

describe("誰能取消", () => {
  it("不能取消別人的預約", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const r = await reserve(ming, a01, "2026-12-14");

    expect(await rules.commands.cancelReservation(as(hua), r.id)).toEqual({
      ok: false,
      error: { code: "forbidden", message: "不能取消別人的預約" },
    });
    expect((await rules.queries.dayStatus("2026-12-14"))[0].reservation?.userName).toBe("王小明");
  });

  it("找不到的預約", async () => {
    const ming = await user("王小明");

    expect(await rules.commands.cancelReservation(as(ming), 999)).toEqual({
      ok: false,
      error: { code: "reservation_not_found", message: "找不到這筆預約" },
    });
  });

  it("已經取消的預約不能再取消，也不會重複寫入操作紀錄", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-14");
    await rules.commands.cancelReservation(as(ming), r.id);

    expect(await rules.commands.cancelReservation(as(ming), r.id)).toEqual({
      ok: false,
      error: { code: "reservation_not_active", message: "這筆預約已經取消了" },
    });
    expect((await rules.queries.listAuditLog()).filter((e) => e.action === "reservation.cancelled")).toHaveLength(1);
  });

  it("同時送出兩次取消，只有一次成功", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-14");

    const results = await Promise.all([
      rules.commands.cancelReservation(as(ming), r.id),
      rules.commands.cancelReservation(as(ming), r.id),
    ]);

    expect(results.filter((x) => x.ok)).toHaveLength(1);
    expect((await rules.queries.listAuditLog()).filter((e) => e.action === "reservation.cancelled")).toHaveLength(1);
  });
});

describe("指定按下取消時的車：預約已被改派就不取消", () => {
  it("預約已被管理者改派到別台車時不取消，回報已改派，預約維持有效、不寫操作紀錄", async () => {
    const a01 = await lift("A-01");
    const a02 = await lift("A-02");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-14");
    const moved = await rules.commands.reassignReservation(admin, r.id, a02.id);
    if (!moved.ok) throw new Error(`setup failed: ${moved.error.message}`);

    const result = await rules.commands.cancelReservation(as(ming), r.id, a01.id);

    expect(result).toEqual({
      ok: false,
      error: { code: "reservation_reassigned", message: "這筆預約已被管理者改派到別台自走車" },
    });
    expect((await rules.queries.myReservations(ming.id, now)).map((i) => i.reservation)).toEqual([{ ...r, liftId: a02.id, liftCode: a02.code, liftSerialNumber: a02.serialNumber }]);
    expect((await rules.queries.listAuditLog()).filter((e) => e.action === "reservation.cancelled")).toHaveLength(0);
  });

  it("車子沒變時照常取消", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-14");

    const result = await rules.commands.cancelReservation(as(ming), r.id, a01.id);

    expect(result.ok && result.value.status).toBe("cancelled");
  });

  it("指定的是改派後的車時照常取消", async () => {
    const a01 = await lift("A-01");
    const a02 = await lift("A-02");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-14");
    const moved = await rules.commands.reassignReservation(admin, r.id, a02.id);
    if (!moved.ok) throw new Error(`setup failed: ${moved.error.message}`);

    const result = await rules.commands.cancelReservation(as(ming), r.id, a02.id);

    expect(result.ok && result.value).toMatchObject({ status: "cancelled", liftId: a02.id });
  });
});

describe("我的預約", () => {
  it("只列出自己今天以後的有效預約，依日期排序，附上自走車和能不能取消", async () => {
    const a01 = await lift("A-01", "一號車");
    const b01 = await lift("B-01", "二號車");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const yesterday = await rules.commands.reserve(as(ming, new Date("2026-12-12T09:00:00+08:00")), {
      liftId: a01.id,
      startDate: "2026-12-12",
      endDate: "2026-12-12",
    });
    if (!yesterday.ok) throw new Error("setup failed");
    const today = await reserve(ming, b01, "2026-12-13");
    const later = await reserve(ming, a01, "2026-12-20");
    const tomorrow = await reserve(ming, a01, "2026-12-14");
    await reserve(hua, b01, "2026-12-14");
    const cancelled = await reserve(ming, a01, "2026-12-15");
    await rules.commands.cancelReservation(as(ming), cancelled.id);

    const mine = await rules.queries.myReservations(ming.id, now);

    expect(mine.map((m) => [m.reservation.id, m.reservation.startDate, m.lift.code, m.cancellable])).toEqual([
      [today.id, "2026-12-13", "B-01", false],
      [tomorrow.id, "2026-12-14", "A-01", true],
      [later.id, "2026-12-20", "A-01", true],
    ]);
  });

  it("今天以後以台灣時間計算；過了午夜，明天的預約就不能取消", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    await reserve(ming, a01, "2026-12-13");
    await reserve(ming, a01, "2026-12-14");
    const midnight = new Date("2026-12-13T16:00:00.000Z"); // 台灣 12/14 00:00

    const mine = await rules.queries.myReservations(ming.id, midnight);

    expect(mine.map((m) => [m.reservation.startDate, m.cancellable])).toEqual([["2026-12-14", false]]);
  });

  it("沒有預約時是空的", async () => {
    const ming = await user("王小明");

    expect(await rules.queries.myReservations(ming.id, now)).toEqual([]);
  });
});

describe("一段日期：使用者只能整段取消", () => {
  it("開始日前一天 23:59 前可以整段取消：每一天都取消，原因是使用者取消，操作紀錄一筆寫明日期範圍", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-15", "2026-12-18");
    const lastMinute = new Date("2026-12-14T23:59:59.999+08:00");

    const result = await rules.commands.cancelReservation(as(ming, lastMinute), r.id);

    expect(result.ok && [result.value.status, result.value.activeDays]).toEqual(["cancelled", 0]);
    expect(await rules.queries.availableLiftsForRange({ from: "2026-12-15", to: "2026-12-18" })).toHaveLength(1);
    const cancelled = (await rules.queries.listAuditLog()).filter((e) => e.action === "reservation.cancelled");
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0].summary).toEqual(
      expect.objectContaining({ startDate: "2026-12-15", endDate: "2026-12-18", days: { from: "2026-12-15", to: "2026-12-18" } }),
    );
  });

  it("開始日當天起就不能取消（過了期限），預約不變", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-15", "2026-12-18");
    const startDay = new Date("2026-12-15T00:00:00+08:00");

    expect(await rules.commands.cancelReservation(as(ming, startDay), r.id)).toEqual({
      ok: false,
      error: { code: "cancel_deadline_passed", message: "預約當天不能取消，如需更改請聯絡管理者" },
    });
    expect((await rules.queries.myReservations(ming.id, startDay))[0].reservation.activeDays).toBe(4);
  });

  it("使用者不能只取消其中幾天：取消其中幾天是管理者的指令", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-15", "2026-12-18");

    const result = await rules.commands.adminCancelReservation(as(ming), r.id, { from: "2026-12-16", to: "2026-12-16" });

    expect(!result.ok && result.error.code).toBe("forbidden");
    expect((await rules.queries.myReservations(ming.id, now))[0].reservation.activeDays).toBe(4);
  });

  it("我的預約標示能不能取消、能不能提早結束", async () => {
    const a01 = await lift("A-01");
    const b01 = await lift("B-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await reserve(ming, a01, "2026-12-13", "2026-12-15");
    await reserve(hua, b01, "2026-12-14", "2026-12-16");

    expect((await rules.queries.myReservations(ming.id, now)).map((m) => [m.cancellable, m.endableEarly])).toEqual([[false, true]]);
    expect((await rules.queries.myReservations(hua.id, now)).map((m) => [m.cancellable, m.endableEarly])).toEqual([[true, false]]);
  });
});

describe("提早結束", () => {
  // 台灣時間 2026-12-15（二）早上 9 點
  const day3 = new Date("2026-12-15T09:00:00+08:00");

  it("開始日當天可以提早結束：今天仍有效，明天起的日子取消（原因：提早結束），可以被別人預約", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const r = await reserve(ming, a01, "2026-12-13", "2026-12-16");

    const result = await rules.commands.endReservationEarly(as(ming), r.id);

    expect(result.ok && result.value.activeRange).toEqual({ from: "2026-12-13", to: "2026-12-13" });
    expect((await rules.queries.dayStatus("2026-12-13"))[0].reservation?.id).toBe(r.id);
    expect((await rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-16" })).ok).toBe(true);
  });

  it("進行中也可以提早結束；寫一筆「提早結束」操作紀錄，寫明釋出的日子", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-13", "2026-12-18");

    const result = await rules.commands.endReservationEarly(as(ming, day3), r.id);

    expect(result.ok && [result.value.activeRange, result.value.activeDays, result.value.endDate]).toEqual([
      { from: "2026-12-13", to: "2026-12-15" },
      3,
      "2026-12-18",
    ]);
    const entries = await rules.queries.listAuditLog({ action: "reservation.ended_early" });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual(
      expect.objectContaining({
        actor: { type: "user", userId: ming.id },
        channel: "chat",
        target: { type: "reservation", id: r.id },
        summary: expect.objectContaining({
          startDate: "2026-12-13",
          endDate: "2026-12-18",
          days: { from: "2026-12-16", to: "2026-12-18" },
          lastDay: "2026-12-15",
        }),
      }),
    );
  });

  it("最後一天不能提早結束", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-13", "2026-12-15");

    expect(await rules.commands.endReservationEarly(as(ming, day3), r.id)).toEqual({
      ok: false,
      error: { code: "cannot_end_early", message: "今天已經是最後一天，不能提早結束" },
    });
  });

  it("只有一天的預約當天不能提早結束", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-13");

    expect(!(await rules.commands.endReservationEarly(as(ming), r.id)).ok).toBe(true);
  });

  it("還沒開始的預約不能提早結束", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-14", "2026-12-16");

    expect(await rules.commands.endReservationEarly(as(ming), r.id)).toEqual({
      ok: false,
      error: { code: "cannot_end_early", message: "預約還沒開始，不能提早結束；要取消請在開始日前一天以前取消" },
    });
  });

  it("不能提早結束別人的預約；已取消的預約不能提早結束", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const r = await reserve(ming, a01, "2026-12-13", "2026-12-16");

    expect(!(await rules.commands.endReservationEarly(as(hua), r.id)).ok).toBe(true);
    await rules.commands.adminCancelReservation(admin, r.id);
    expect(await rules.commands.endReservationEarly(as(ming), r.id)).toEqual({
      ok: false,
      error: { code: "reservation_not_active", message: "這筆預約已經取消了" },
    });
  });

  it("提早結束釋出的日子不算進預約天數", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const r = await reserve(ming, a01, "2026-12-13", "2026-12-18");

    await rules.commands.endReservationEarly(as(ming, day3), r.id);

    expect(await rules.queries.reservationDayCounts(day3)).toEqual({ [ming.id]: { thisMonth: 3, total: 3 } });
  });
});
