import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, Lift, Site, User } from "./types";

// 台灣時間 2026-12-13（日）早上 9 點
const now = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

let store: Store;
let rules: ReservationRules;
let north: Site;
let south: Site;

beforeEach(async () => {
  store = createMemoryStore();
  rules = createReservationRules(store);
  north = await site("北廠");
  south = await site("南廠");
});

async function site(name: string): Promise<Site> {
  const result = await rules.commands.createSite(admin, { name });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

async function lift(s: Site, serialNumber: string, code: string | null): Promise<Lift> {
  const result = await rules.commands.createLift(admin, { siteId: s.id, serialNumber, code: code ?? "", name: "車", note: "" });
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

/** 管理者補登（開始日可以是過去） */
async function reserve(u: User, l: Lift, startDate: string, endDate: string) {
  const result = await rules.commands.adminReserve(admin, { userId: u.id, liftId: l.id, startDate, endDate });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

describe("換廠區：出廠序號", () => {
  it("新廠區有未除役的同序號車時擋下（先於確認取消預約），車子留在原廠區，預約不受影響，不寫操作紀錄", async () => {
    const a01 = await lift(north, "SN-1", "A-01");
    await lift(south, "SN-1", "S-01");
    const ming = await user("王小明");
    await reserve(ming, a01, "2026-12-14", "2026-12-15");
    const [reservations, logged] = [await store.reservations.list(), await rules.queries.listAuditLog()];
    const taken = { ok: false, error: { code: "lift_serial_taken", message: "南廠已經有出廠序號「SN-1」的自走車" } };

    expect(await rules.commands.moveLift(admin, a01.id, { siteId: south.id, code: "S-02" })).toEqual(taken);
    expect(await rules.commands.moveLift(admin, a01.id, { siteId: south.id, code: "S-02", confirmed: true })).toEqual(taken);
    expect(await rules.queries.findLift(a01.id)).toEqual(a01);
    expect(await store.reservations.list()).toEqual(reservations);
    expect(await rules.queries.listAuditLog()).toEqual(logged);
  });

  it("新廠區只有已除役的同序號車時可以換過去", async () => {
    const a01 = await lift(north, "SN-1", "A-01");
    const old = await lift(south, "SN-1", "S-01");
    await rules.commands.setLiftStatus(admin, old.id, "retired");

    expect(await rules.commands.moveLift(admin, a01.id, { siteId: south.id })).toMatchObject({
      ok: true,
      value: { status: "moved", lift: { siteId: south.id, serialNumber: "SN-1", code: null } },
    });
  });
});

describe("換廠區：車號", () => {
  it("換廠區後舊車號清空（進場檢查中），寫入操作紀錄", async () => {
    const a01 = await lift(north, "SN-1", "A-01");

    const result = await rules.commands.moveLift(admin, a01.id, { siteId: south.id });

    expect(result).toEqual({
      ok: true,
      value: { status: "moved", lift: { ...a01, siteId: south.id, code: null }, cancelled: [] },
      notifications: [],
    });
    expect((await rules.queries.listAuditLog())[0]).toMatchObject({
      action: "lift.moved",
      target: { type: "lift", id: a01.id },
      summary: {
        serialNumber: "SN-1",
        before: { siteId: north.id, siteName: "北廠", code: "A-01" },
        after: { siteId: south.id, siteName: "南廠", code: null },
        cancelledReservationIds: [],
      },
    });
  });

  it("同時填新車號時存成新車號；新車號和新廠區的車重複時擋下，什麼都不改", async () => {
    const a01 = await lift(north, "SN-1", "A-01");
    await lift(south, "SN-2", "S-01");

    expect(await rules.commands.moveLift(admin, a01.id, { siteId: south.id, code: "S-01" })).toEqual({
      ok: false,
      error: { code: "lift_code_taken", message: "南廠已經有車號「S-01」的自走車" },
    });
    expect(await rules.queries.findLift(a01.id)).toEqual(a01);

    const moved = await rules.commands.moveLift(admin, a01.id, { siteId: south.id, code: " S-02 " });
    expect(moved).toMatchObject({ ok: true, value: { status: "moved", lift: { siteId: south.id, code: "S-02" } } });
  });

  it("新車號的全形字轉成半形再檢查重複和儲存（#280）", async () => {
    const car = await lift(north, "SN-1", "1");
    await lift(south, "SN-2", "10");

    expect(await rules.commands.moveLift(admin, car.id, { siteId: south.id, code: "１０" })).toEqual({
      ok: false,
      error: { code: "lift_code_taken", message: "南廠已經有車號「10」的自走車" },
    });
    expect(await rules.commands.moveLift(admin, car.id, { siteId: south.id, code: "１１" })).toMatchObject({
      ok: true,
      value: { status: "moved", lift: { siteId: south.id, code: "11" } },
    });
  });

  it("新廠區已經有同一個舊車號的車也可以換過去（舊車號會清空）", async () => {
    const a01 = await lift(north, "SN-1", "A-01");
    await lift(south, "SN-2", "A-01");

    expect(await rules.commands.moveLift(admin, a01.id, { siteId: south.id })).toMatchObject({
      ok: true,
      value: { status: "moved", lift: { siteId: south.id, code: null } },
    });
  });

  it("新廠區未除役的車（含進場檢查中）已經 30 台時擋下", async () => {
    for (let i = 1; i <= 29; i++) await lift(south, `SN-S${i}`, `S-${i}`);
    await lift(south, "SN-S30", null);
    const a01 = await lift(north, "SN-1", "A-01");

    expect(await rules.commands.moveLift(admin, a01.id, { siteId: south.id })).toMatchObject({
      ok: false,
      error: { code: "site_full" },
    });
  });
});

describe("換廠區：今天起還有預約", () => {
  it("沒確認時先回傳受影響的預約（誰、今天起的哪幾天），什麼都不改", async () => {
    const a01 = await lift(north, "SN-1", "A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const ongoing = await reserve(ming, a01, "2026-12-11", "2026-12-14");
    const upcoming = await reserve(hua, a01, "2026-12-20", "2026-12-22");
    await reserve(hua, a01, "2026-12-01", "2026-12-02");
    const logged = (await rules.queries.listAuditLog()).length;

    const result = await rules.commands.moveLift(admin, a01.id, { siteId: south.id, code: "S-01" });

    expect(result).toEqual({
      ok: true,
      value: {
        status: "needs_confirmation",
        affected: [
          { reservation: expect.objectContaining({ id: ongoing.id, userName: "王小明" }), days: { from: "2026-12-13", to: "2026-12-14" } },
          { reservation: expect.objectContaining({ id: upcoming.id, userName: "李小華" }), days: { from: "2026-12-20", to: "2026-12-22" } },
        ],
      },
      notifications: [],
    });
    expect(await rules.queries.findLift(a01.id)).toEqual(a01);
    expect((await store.reservations.findById(ongoing.id))?.activeDays).toBe(4);
    expect((await store.reservations.findById(upcoming.id))?.status).toBe("active");
    expect(await rules.queries.listAuditLog()).toHaveLength(logged);
  });

  it("確認後：換廠區；進行中的預約保留過去的日子、今天起取消，還沒開始的整段取消；回傳推播對象和受影響的預約", async () => {
    const a01 = await lift(north, "SN-1", "A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const ongoing = await reserve(ming, a01, "2026-12-11", "2026-12-14");
    const upcoming = await reserve(hua, a01, "2026-12-20", "2026-12-22");

    const result = await rules.commands.moveLift(admin, a01.id, { siteId: south.id, confirmed: true });

    expect(result).toEqual({
      ok: true,
      value: {
        status: "moved",
        lift: { ...a01, siteId: south.id, code: null },
        cancelled: [
          { reservation: expect.objectContaining({ id: ongoing.id }), days: { from: "2026-12-13", to: "2026-12-14" } },
          { reservation: expect.objectContaining({ id: upcoming.id }), days: { from: "2026-12-20", to: "2026-12-22" } },
        ],
      },
      notifications: [
        {
          userId: ming.id,
          kind: "reservation.cancelled_by_lift",
          lift: { id: a01.id, serialNumber: a01.serialNumber, name: "車", siteName: "北廠" },
          cause: "moved",
          dates: ["2026-12-13", "2026-12-14"],
          record: { event: "cancelled", reservationIds: [ongoing.id] },
        },
        {
          userId: hua.id,
          kind: "reservation.cancelled_by_lift",
          lift: { id: a01.id, serialNumber: a01.serialNumber, name: "車", siteName: "北廠" },
          cause: "moved",
          dates: ["2026-12-20", "2026-12-21", "2026-12-22"],
          record: { event: "cancelled", reservationIds: [upcoming.id] },
        },
      ],
    });
    expect(await store.reservations.findById(ongoing.id)).toMatchObject({
      status: "active",
      siteId: north.id,
      liftCode: "A-01",
      activeRange: { from: "2026-12-11", to: "2026-12-12" },
    });
    expect(await store.reservations.findById(upcoming.id)).toMatchObject({ status: "cancelled", activeDays: 0 });
    expect((await store.reservations.days(upcoming.id)).map((d) => d.cancelReason)).toEqual(["lift_moved", "lift_moved", "lift_moved"]);
  });

  it("確認後的操作紀錄：換廠區（列出因此取消的預約），以及每筆被取消的預約", async () => {
    const a01 = await lift(north, "SN-1", "A-01");
    const ming = await user("王小明");
    const ongoing = await reserve(ming, a01, "2026-12-11", "2026-12-14");

    await rules.commands.moveLift(admin, a01.id, { siteId: south.id, code: "S-01", confirmed: true });

    const [moved, cancelled] = await rules.queries.listAuditLog();
    expect(moved).toMatchObject({
      action: "lift.moved",
      summary: {
        serialNumber: "SN-1",
        before: { siteId: north.id, code: "A-01" },
        after: { siteId: south.id, code: "S-01" },
        cancelledReservationIds: [ongoing.id],
      },
    });
    expect(cancelled).toMatchObject({
      action: "reservation.cancelled",
      target: { type: "reservation", id: ongoing.id },
      summary: {
        siteId: north.id,
        siteName: "北廠",
        liftCode: "A-01",
        liftSerialNumber: "SN-1",
        days: { from: "2026-12-13", to: "2026-12-14" },
        reason: "lift.moved",
      },
    });
  });

  it("換廠區後，過去的預約和操作紀錄仍然顯示當時的廠區和車號；操作紀錄的對象以當時的廠區＋出廠序號稱呼", async () => {
    const a01 = await lift(north, "SN-1", "A-01");
    const ming = await user("王小明");
    const past = await reserve(ming, a01, "2026-12-01", "2026-12-02");

    await rules.commands.moveLift(admin, a01.id, { siteId: south.id, code: "S-07" });

    const { rows } = await rules.queries.reservationList({ userId: ming.id });
    expect(rows.map((r) => [r.reservation.id, r.site.name, r.reservation.liftCode, r.reservation.liftSerialNumber])).toEqual([
      [past.id, "北廠", "A-01", "SN-1"],
    ]);
    const created = (await rules.queries.auditLogPage({ action: "reservation.created" })).rows[0];
    expect(created).toMatchObject({ siteName: "北廠", liftCode: "A-01", liftSerialNumber: "SN-1" });
    expect(created.targetLabel).toBe("預約 2026-12-01 – 2026-12-02 北廠 SN-1（王小明）");
  });
});
