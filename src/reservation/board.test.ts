// 車況表的日期：開始日、往後的上限，以及過去的日子怎麼顯示、能不能補登和管理（#236）。
import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { Board, CommandContext, CommandResult, Lift, Reservation, Site, User } from "./types";

// 台灣時間 2026-12-13（日）早上 9 點；今天 + 43 天是 2027-01-25
const now = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

let rules: ReservationRules;
let north: Site;
let ming: User;

function ok<T>(result: CommandResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

async function lift(serialNumber: string, code = ""): Promise<Lift> {
  return ok(await rules.commands.createLift(admin, { siteId: north.id, serialNumber, code, name: "車", note: "" }));
}

async function reserve(target: Lift, startDate: string, endDate = startDate): Promise<Reservation> {
  return ok(await rules.commands.adminReserve(admin, { userId: ming.id, liftId: target.id, startDate, endDate }));
}

beforeEach(async () => {
  rules = createReservationRules(createMemoryStore());
  north = ok(await rules.commands.createSite(admin, { name: "北廠" }));
  const registered = ok(await rules.commands.registerUser({ now }, { lineUserId: "U-1", name: "王小明", phone: "0912345678", trade: "partition" }));
  ming = ok(await rules.commands.activateUser(admin, registered.id));
});

const span = (board: Board) => [board.dates[0], board.dates.at(-1), board.dates.length];

/** 某台車在某一天的格子：狀態、預約人、能不能補登、能不能管理 */
function cellOf(board: Board, target: Lift, date: string) {
  const { state, reservation, canReserve, canManage } = board.rows.find((r) => r.lift.id === target.id)!.cells[board.dates.indexOf(date)];
  return { state, userName: reservation?.userName ?? null, canReserve, canManage };
}

const RESERVED = { state: "reserved", userName: "王小明", canReserve: false, canManage: true };
const AVAILABLE = { state: "available", userName: null, canReserve: true, canManage: false };
const EMPTY = { state: "empty", userName: null, canReserve: false, canManage: false };
const blocked = (state: "maintenance" | "pending_check") => ({ state, userName: null, canReserve: false, canManage: false });

describe("車況表的開始日", () => {
  it("沒有指定時從今天起 14 天", async () => {
    expect(span(await rules.queries.board(now))).toEqual(["2026-12-13", "2026-12-26", 14]);
  });

  it("不是有效日期時從今天起 14 天", async () => {
    for (const startDate of ["", "abc", "2026-02-30", "2026-12-1", "2026/12/01"]) {
      expect(span(await rules.queries.board(now, { startDate }))).toEqual(["2026-12-13", "2026-12-26", 14]);
    }
  });

  it("今天以台灣時間判斷，午夜前後不同", async () => {
    const before = await rules.queries.board(new Date("2026-12-13T23:59:59+08:00"));
    const after = await rules.queries.board(new Date("2026-12-14T00:00:00+08:00"));
    expect([before.dates[0], after.dates[0]]).toEqual(["2026-12-13", "2026-12-14"]);
  });

  it("午夜過後，昨天的格子改成過去的顯示方式", async () => {
    const a01 = await lift("SN-1", "A-01");
    ok(await rules.commands.setLiftStatus(admin, a01.id, "maintenance"));
    const startDate = "2026-12-13";
    const before = await rules.queries.board(new Date("2026-12-13T23:59:59+08:00"), { startDate });
    const after = await rules.queries.board(new Date("2026-12-14T00:00:00+08:00"), { startDate });
    expect([cellOf(before, a01, startDate), cellOf(after, a01, startDate)]).toEqual([blocked("maintenance"), EMPTY]);
  });

  it("指定過去的日期時從那一天起 14 天，很久以前也可以", async () => {
    expect(span(await rules.queries.board(now, { startDate: "2026-11-29" }))).toEqual(["2026-11-29", "2026-12-12", 14]);
    expect(span(await rules.queries.board(now, { startDate: "2001-12-25" }))).toEqual(["2001-12-25", "2002-01-07", 14]);
  });

  it("最晚是今天 + 43 天，超過時當作那一天", async () => {
    expect((await rules.queries.board(now)).lastStart).toBe("2027-01-25");
    expect((await rules.queries.board(now, { startDate: "2027-01-25" })).dates[0]).toBe("2027-01-25");
    expect((await rules.queries.board(now, { startDate: "2027-01-26" })).dates[0]).toBe("2027-01-25");
    expect((await rules.queries.board(now, { startDate: "9999-12-31" })).dates[0]).toBe("2027-01-25");
  });

  it("這一段已經包含今天 + 43 天時不能再往後翻", async () => {
    const hasNext = async (startDate?: string) => (await rules.queries.board(now, { startDate })).hasNext;
    expect(await hasNext()).toBe(true);
    expect(await hasNext("2020-01-01")).toBe(true);
    // 最後一天是 2027-01-24
    expect(await hasNext("2027-01-11")).toBe(true);
    // 最後一天是 2027-01-25
    expect(await hasNext("2027-01-12")).toBe(false);
    expect(await hasNext("2027-01-25")).toBe(false);
  });
});

describe("車況表過去的日子", () => {
  it("可使用的車：過去的空格可以補登，預約可以管理", async () => {
    const a01 = await lift("SN-1", "A-01");
    await reserve(a01, "2026-12-10");
    const board = await rules.queries.board(now, { startDate: "2026-12-09" });
    expect(cellOf(board, a01, "2026-12-09")).toEqual(AVAILABLE);
    expect(cellOf(board, a01, "2026-12-10")).toEqual(RESERVED);
    expect(cellOf(board, a01, "2026-12-13")).toEqual(AVAILABLE);
  });

  it("現在維修中的車：過去顯示預約人或不能補登的空格，今天起是維修中", async () => {
    const a01 = await lift("SN-1", "A-01");
    await reserve(a01, "2026-12-11", "2026-12-12");
    ok(await rules.commands.setLiftStatus(admin, a01.id, "maintenance"));
    const board = await rules.queries.board(now, { startDate: "2026-12-10" });
    expect(["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"].map((d) => cellOf(board, a01, d))).toEqual([
      EMPTY,
      RESERVED,
      RESERVED,
      blocked("maintenance"),
      blocked("maintenance"),
    ]);
  });

  it("現在進場檢查中的車：過去顯示預約人或不能補登的空格，今天起是進場檢查中", async () => {
    const a01 = await lift("SN-1", "A-01");
    await reserve(a01, "2026-12-12");
    // 換廠區時沒有給新車號，就是進場檢查中
    const south = ok(await rules.commands.createSite(admin, { name: "南廠" }));
    ok(await rules.commands.moveLift(admin, a01.id, { siteId: south.id }));
    const board = await rules.queries.board(now, { startDate: "2026-12-11" });
    expect(["2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"].map((d) => cellOf(board, a01, d))).toEqual([
      EMPTY,
      RESERVED,
      blocked("pending_check"),
      blocked("pending_check"),
    ]);
  });

  it("canReserve 和補登的規則一致：可使用的車補得進去，維修中的車被擋下", async () => {
    const a01 = await lift("SN-1", "A-01");
    const input = { userId: ming.id, liftId: a01.id, startDate: "2026-12-10", endDate: "2026-12-10" };
    ok(await rules.commands.setLiftStatus(admin, a01.id, "maintenance"));
    expect(await rules.commands.adminReserve(admin, input)).toMatchObject({ ok: false, error: { code: "lift_unavailable" } });
    ok(await rules.commands.setLiftStatus(admin, a01.id, "available"));
    expect(await rules.commands.adminReserve(admin, input)).toMatchObject({ ok: true });
  });

  it("現在維修中的車，過去的預約可以取消、改派", async () => {
    const a01 = await lift("SN-1", "A-01");
    const b01 = await lift("SN-2", "B-01");
    const cancelled = await reserve(a01, "2026-12-10");
    const reassigned = await reserve(a01, "2026-12-11");
    ok(await rules.commands.setLiftStatus(admin, a01.id, "maintenance"));

    ok(await rules.commands.adminCancelReservation(admin, cancelled.id));
    ok(await rules.commands.reassignReservation(admin, reassigned.id, b01.id));

    const board = await rules.queries.board(now, { startDate: "2026-12-10" });
    expect(cellOf(board, a01, "2026-12-10")).toEqual(EMPTY);
    expect(cellOf(board, a01, "2026-12-11")).toEqual(EMPTY);
    expect(cellOf(board, b01, "2026-12-11")).toEqual(RESERVED);
  });
});

describe("取消過去預約的 LINE 通知", () => {
  it("車子之後換了廠區和車號時，通知寫預約當時的廠區和車號", async () => {
    const a01 = await lift("SN-1", "A-01");
    const first = await reserve(a01, "2026-12-11");
    const second = await reserve(a01, "2026-12-12");
    const south = ok(await rules.commands.createSite(admin, { name: "南廠" }));
    const notified = async (id: number) => {
      const result = await rules.commands.adminCancelReservation(admin, id);
      return result.ok && result.notifications.map((n) => ("lift" in n ? n.lift : null));
    };

    ok(await rules.commands.moveLift(admin, a01.id, { siteId: south.id }));
    expect(await notified(first.id)).toEqual([expect.objectContaining({ siteName: "北廠", code: "A-01" })]);
    ok(await rules.commands.updateLift(admin, a01.id, { name: "車", note: "", code: "S-01" }));
    expect(await notified(second.id)).toEqual([expect.objectContaining({ siteName: "北廠", code: "A-01" })]);
  });
});

describe("車況表過去日子的規則不影響其他查詢", () => {
  it("某一天的車況和可預約的自走車，過去的日子仍照車子目前的狀態", async () => {
    const a01 = await lift("SN-1", "A-01");
    const b01 = await lift("SN-2", "B-01");
    await lift("SN-3");
    await reserve(a01, "2026-12-10");
    ok(await rules.commands.setLiftStatus(admin, a01.id, "maintenance"));

    expect((await rules.queries.dayStatus("2026-12-10")).map((d) => d.state)).toEqual(["maintenance", "available", "pending_check"]);
    expect((await rules.queries.availableLifts("2026-12-11")).map((l) => l.id)).toEqual([b01.id]);
    expect((await rules.queries.availableLiftsForRange({ from: "2026-12-11", to: "2026-12-14" })).map((l) => l.lift.id)).toEqual([b01.id]);
  });
});
