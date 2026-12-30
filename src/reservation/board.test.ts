// 車況表的日期：開始日、往後的上限，以及過去的日子怎麼顯示、能不能補登和管理（#236）；換過廠區的車列在當時的廠區（#237）；已除役的車過去有預約時列出來（#238）。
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

async function lift(serialNumber: string, code = "", site = north): Promise<Lift> {
  return ok(await rules.commands.createLift(admin, { siteId: site.id, serialNumber, code, name: "車", note: "" }));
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

/** 某台車在某一天的格子（現在廠區那一列）：狀態、預約人、能不能補登、能不能管理 */
function cellOf(board: Board, target: Lift, date: string) {
  const { state, reservation, canReserve, canManage } = board.rows.find((r) => r.current && r.lift.id === target.id)!.cells[board.dates.indexOf(date)];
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

const ELSEWHERE = { state: "reserved_elsewhere", userName: null, canReserve: false, canManage: false };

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

  it("現在進場檢查中的車：過去的日子不顯示進場檢查中，今天起是進場檢查中", async () => {
    const a01 = await lift("SN-1", "A-01");
    await reserve(a01, "2026-12-12");
    // 換廠區時沒有給新車號，就是進場檢查中
    const south = ok(await rules.commands.createSite(admin, { name: "南廠" }));
    ok(await rules.commands.moveLift(admin, a01.id, { siteId: south.id }));
    const board = await rules.queries.board(now, { startDate: "2026-12-11" });
    expect(["2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"].map((d) => cellOf(board, a01, d))).toEqual([
      EMPTY,
      ELSEWHERE,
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
  it("車子之後換了廠區和車號時，通知寫預約當時的廠區和車子現在的出廠序號", async () => {
    const a01 = await lift("SN-1", "A-01");
    const first = await reserve(a01, "2026-12-11");
    const second = await reserve(a01, "2026-12-12");
    const south = ok(await rules.commands.createSite(admin, { name: "南廠" }));
    const notified = async (id: number) => {
      const result = await rules.commands.adminCancelReservation(admin, id);
      return result.ok && result.notifications.map((n) => ("lift" in n ? n.lift : null));
    };

    ok(await rules.commands.moveLift(admin, a01.id, { siteId: south.id }));
    expect(await notified(first.id)).toEqual([expect.objectContaining({ siteName: "北廠", serialNumber: "SN-1" })]);
    ok(await rules.commands.updateLift(admin, a01.id, { name: "車", note: "", code: "S-01" }));
    expect(await notified(second.id)).toEqual([expect.objectContaining({ siteName: "北廠", serialNumber: "SN-1" })]);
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

describe("車況表上換過廠區的車（#237）", () => {
  let south: Site;

  beforeEach(async () => {
    south = ok(await rules.commands.createSite(admin, { name: "南廠" }));
  });

  const move = async (target: Lift, site: Site, code: string, at = now) =>
    ok(await rules.commands.moveLift({ ...admin, now: at }, target.id, { siteId: site.id, code, confirmed: true }));

  /** 每一列：廠區、車號、是不是現在的廠區 */
  const rowsOf = (board: Board) => board.rows.map((r) => [r.site.name, r.code, r.current]);

  /** 某個廠區那一列的格子 */
  function siteCells(board: Board, site: Site, from: string, to = from) {
    return board.rows
      .find((r) => r.site.id === site.id)!
      .cells.filter((c) => c.date >= from && c.date <= to)
      .map(({ state, reservation, canReserve, canManage, elsewhereSiteName }) => ({
        state,
        userName: reservation?.userName ?? null,
        canReserve,
        canManage,
        elsewhereSiteName,
      }));
  }

  it("過去的預約列在當時的廠區和車號，一段跨兩個廠區時各列一排", async () => {
    const a05 = await lift("SN-5", "A-05");
    await reserve(a05, "2026-12-09");
    await move(a05, south, "S-01");
    await reserve(a05, "2026-12-11");

    const board = await rules.queries.board(now, { startDate: "2026-12-08" });

    expect(rowsOf(board)).toEqual([
      ["北廠", "A-05", false],
      ["南廠", "S-01", true],
    ]);
    expect(siteCells(board, north, "2026-12-09")).toEqual([{ ...RESERVED, elsewhereSiteName: null }]);
    expect(siteCells(board, north, "2026-12-11")).toEqual([{ ...EMPTY, elsewhereSiteName: null }]);
    expect(siteCells(board, south, "2026-12-11")).toEqual([{ ...RESERVED, elsewhereSiteName: null }]);
  });

  it("換過好幾個廠區時，每個當時的廠區各列一排", async () => {
    const east = ok(await rules.commands.createSite(admin, { name: "東廠" }));
    const a05 = await lift("SN-5", "A-05");
    await reserve(a05, "2026-12-09");
    await move(a05, south, "S-01");
    await reserve(a05, "2026-12-10");
    await move(a05, east, "E-01");

    const board = await rules.queries.board(now, { startDate: "2026-12-08" });
    expect(new Set(rowsOf(board).map((r) => r.join()))).toEqual(new Set(["北廠,A-05,false", "南廠,S-01,false", "東廠,E-01,true"]));
    expect(siteCells(board, east, "2026-12-09", "2026-12-10").map((c) => c.elsewhereSiteName)).toEqual(["北廠", "南廠"]);
  });

  it("換回原本的廠區時，那裡只有現在的一排", async () => {
    const a05 = await lift("SN-5", "A-05");
    await reserve(a05, "2026-12-09");
    await move(a05, south, "S-01");
    await move(a05, north, "A-06");

    const board = await rules.queries.board(now, { startDate: "2026-12-08" });
    expect(rowsOf(board)).toEqual([["北廠", "A-06", true]]);
    expect(cellOf(board, a05, "2026-12-09")).toEqual(RESERVED);
  });

  it("同一個舊廠區有不同車號時，用這一段裡最近一筆預約的車號", async () => {
    const a05 = await lift("SN-5", "A-05");
    // 最後補登的是 12/9，但日期最近的是 12/10，用 12/10 那一筆的車號
    await reserve(a05, "2026-12-08");
    ok(await rules.commands.updateLift(admin, a05.id, { name: "車", note: "", code: "A-06" }));
    await reserve(a05, "2026-12-10");
    ok(await rules.commands.updateLift(admin, a05.id, { name: "車", note: "", code: "A-07" }));
    await reserve(a05, "2026-12-09");
    await move(a05, south, "S-01");

    expect(rowsOf(await rules.queries.board(now, { startDate: "2026-12-08" }))[0]).toEqual(["北廠", "A-06", false]);
    // 這一段只看得到 12/8 那一筆
    expect(rowsOf(await rules.queries.board(now, { startDate: "2026-11-25" }))[0]).toEqual(["北廠", "A-05", false]);
  });

  it("那一段的過去日子在舊廠區沒有有效預約時，不列出舊廠區那一排", async () => {
    const a05 = await lift("SN-5", "A-05");
    const cancelled = await reserve(a05, "2026-12-10");
    await reserve(a05, "2026-11-20");
    await move(a05, south, "S-01");
    ok(await rules.commands.adminCancelReservation(admin, cancelled.id));

    expect(rowsOf(await rules.queries.board(now, { startDate: "2026-12-08" }))).toEqual([["南廠", "S-01", true]]);
    expect(rowsOf(await rules.queries.board(now))).toEqual([["南廠", "S-01", true]]);
    expect(rowsOf(await rules.queries.board(now, { startDate: "2026-11-15" }))).toHaveLength(2);
  });

  it("現在廠區那一排標示當天在哪個廠區已預約，不能點", async () => {
    const a05 = await lift("SN-5", "A-05");
    await reserve(a05, "2026-12-09");
    await move(a05, south, "S-01");
    const board = await rules.queries.board(now, { startDate: "2026-12-08" });
    expect(siteCells(board, south, "2026-12-08", "2026-12-09")).toEqual([
      { ...AVAILABLE, elsewhereSiteName: null },
      { ...ELSEWHERE, elsewhereSiteName: "北廠" },
    ]);
  });

  it("舊廠區那一排的空格不能補登，今天和之後也一樣", async () => {
    const a05 = await lift("SN-5", "A-05");
    // 跨到今天之後的預約，換廠區時今天起的日子取消、過去的保留
    await reserve(a05, "2026-12-11", "2026-12-14");
    await move(a05, south, "S-01");
    await reserve(a05, "2026-12-15");
    const board = await rules.queries.board(now, { startDate: "2026-12-10" });
    const empty = { ...EMPTY, elsewhereSiteName: null };
    const reserved = { ...RESERVED, elsewhereSiteName: null };
    expect(siteCells(board, north, "2026-12-10", "2026-12-15")).toEqual([empty, reserved, reserved, empty, empty, empty]);
    expect(siteCells(board, south, "2026-12-13", "2026-12-15").map((c) => c.state)).toEqual(["available", "available", "reserved"]);
  });

  it("舊廠區那一排的預約可以取消、改派", async () => {
    const a05 = await lift("SN-5", "A-05");
    const b01 = await lift("SN-6", "B-01");
    const cancelled = await reserve(a05, "2026-12-09");
    const reassigned = await reserve(a05, "2026-12-10");
    await move(a05, south, "S-01");

    ok(await rules.commands.adminCancelReservation(admin, cancelled.id));
    ok(await rules.commands.reassignReservation(admin, reassigned.id, b01.id));

    const board = await rules.queries.board(now, { startDate: "2026-12-08" });
    expect(new Set(rowsOf(board).map((r) => r.join()))).toEqual(new Set(["北廠,B-01,true", "南廠,S-01,true"]));
    expect(cellOf(board, b01, "2026-12-10")).toEqual(RESERVED);
    expect(cellOf(board, a05, "2026-12-09")).toEqual(AVAILABLE);
  });

  it("廠區篩選依當時的廠區", async () => {
    const a05 = await lift("SN-5", "A-05");
    await reserve(a05, "2026-12-09");
    await move(a05, south, "S-01");
    const filtered = async (site: Site) => rowsOf(await rules.queries.board(now, { startDate: "2026-12-08", siteId: site.id }));
    expect(await filtered(north)).toEqual([["北廠", "A-05", false]]);
    expect(await filtered(south)).toEqual([["南廠", "S-01", true]]);
  });

  it("舊廠區已停用時，在全部廠區仍然列出", async () => {
    const a05 = await lift("SN-5", "A-05");
    await reserve(a05, "2026-12-09");
    await move(a05, south, "S-01");
    ok(await rules.commands.disableSite(admin, north.id));
    expect(rowsOf(await rules.queries.board(now, { startDate: "2026-12-08" }))).toEqual([
      ["北廠", "A-05", false],
      ["南廠", "S-01", true],
    ]);
  });

  it("同廠區依車子現在的出廠序號自然排序，不看車號（#266）", async () => {
    await lift("19830", "1");
    await lift("9999", "2");
    await lift("19827");
    await lift("19828", "A-01", south);
    await lift("10", "S-01", south);
    const board = await rules.queries.board(now);
    expect(board.rows.map((r) => [r.site.name, r.lift.serialNumber])).toEqual([
      ["北廠", "9999"],
      ["北廠", "19827"],
      ["北廠", "19830"],
      ["南廠", "10"],
      ["南廠", "19828"],
    ]);
  });

  it("舊廠區的列依車子現在的出廠序號，和那個廠區現在的車一起排序，灰字的車號是當時的", async () => {
    const moved = await lift("SN-2", "A-09");
    await reserve(moved, "2026-12-09");
    await move(moved, south, "S-01");
    await lift("SN-3", "A-01");
    await lift("SN-10");
    await lift("SN-1", "A-03");
    await lift("SN-0", "S-00", south);
    const board = await rules.queries.board(now, { startDate: "2026-12-08" });
    expect(board.rows.map((r) => [r.site.name, r.lift.serialNumber, r.code, r.current])).toEqual([
      ["北廠", "SN-1", "A-03", true],
      ["北廠", "SN-2", "A-09", false],
      ["北廠", "SN-3", "A-01", true],
      ["北廠", "SN-10", null, true],
      ["南廠", "SN-0", "S-00", true],
      ["南廠", "SN-2", "S-01", true],
    ]);
  });

  it("可預約的自走車和某一天的車況仍照車子現在的廠區", async () => {
    const a05 = await lift("SN-5", "A-05");
    await reserve(a05, "2026-12-09");
    await move(a05, south, "S-01");
    const day = await rules.queries.dayStatus("2026-12-09");
    expect(day.map((d) => [d.site.name, d.lift.code, d.state, d.reservation?.userName])).toEqual([["南廠", "S-01", "reserved", "王小明"]]);
    expect(await rules.queries.dayStatus("2026-12-09", { siteId: north.id })).toEqual([]);
    expect(await rules.queries.availableLifts("2026-12-09")).toEqual([]);
    expect((await rules.queries.availableLiftsForRange({ from: "2026-12-10", to: "2026-12-11" })).map((l) => l.site.name)).toEqual(["南廠"]);
  });
});

describe("車況表上已除役的車（#238）", () => {
  let south: Site;

  beforeEach(async () => {
    south = ok(await rules.commands.createSite(admin, { name: "南廠" }));
  });

  const retire = async (target: Lift) => ok(await rules.commands.setLiftStatus(admin, target.id, "retired"));

  /** 每一列：廠區、車號、是不是現在的廠區、車子現在的狀態 */
  const rowsOf = (board: Board) => board.rows.map((r) => [r.site.name, r.code, r.current, r.lift.status]);

  /** 某一列不是空格的日子：[日期, 狀態, 預約人] */
  const filled = (row: Board["rows"][number]) =>
    row.cells.flatMap((c) => (c.state === "empty" ? [] : [[c.date, c.state, c.reservation?.userName]]));

  it("過去的日子有有效預約時，列在預約當時的廠區，用當時的車號", async () => {
    const a01 = await lift("SN-1", "A-01");
    await reserve(a01, "2026-12-09");
    // 預約之後在同一個廠區改過車號，才除役
    ok(await rules.commands.updateLift(admin, a01.id, { name: "車", note: "", code: "A-99" }));
    await retire(a01);

    const board = await rules.queries.board(now, { startDate: "2026-12-08" });

    expect(rowsOf(board)).toEqual([["北廠", "A-01", false, "retired"]]);
    expect(filled(board.rows[0])).toEqual([["2026-12-09", "reserved", "王小明"]]);
  });

  it("那一段的過去日子沒有有效預約時不列出，從今天起的那一段也不列出", async () => {
    const a01 = await lift("SN-1", "A-01");
    const never = await lift("SN-2", "A-02");
    await reserve(a01, "2026-11-20");
    const cancelled = await reserve(a01, "2026-12-10");
    // 跨到今天之後的預約，除役時今天起的日子取消
    await reserve(a01, "2026-12-15");
    await retire(a01);
    await retire(never);
    ok(await rules.commands.adminCancelReservation(admin, cancelled.id));

    expect((await rules.queries.board(now, { startDate: "2026-12-08" })).rows).toEqual([]);
    expect((await rules.queries.board(now)).rows).toEqual([]);
    expect(rowsOf(await rules.queries.board(now, { startDate: "2026-11-15" }))).toEqual([["北廠", "A-01", false, "retired"]]);
  });

  it("除役前換過廠區、一段跨兩個廠區都有預約時，兩個廠區各列一排；廠區篩選依當時的廠區", async () => {
    const a01 = await lift("SN-1", "A-01");
    await reserve(a01, "2026-12-09");
    ok(await rules.commands.moveLift(admin, a01.id, { siteId: south.id, code: "S-01", confirmed: true }));
    await reserve(a01, "2026-12-11");
    await retire(a01);

    const board = await rules.queries.board(now, { startDate: "2026-12-08" });

    expect(rowsOf(board)).toEqual([
      ["北廠", "A-01", false, "retired"],
      ["南廠", "S-01", false, "retired"],
    ]);
    expect(board.rows.map(filled)).toEqual([[["2026-12-09", "reserved", "王小明"]], [["2026-12-11", "reserved", "王小明"]]]);
    expect(rowsOf(await rules.queries.board(now, { startDate: "2026-12-08", siteId: south.id }))).toEqual([["南廠", "S-01", false, "retired"]]);
  });

  it("整排都不能補登，也不能取消、改派；預約人、日期和備註仍然帶出來", async () => {
    const a01 = await lift("SN-1", "A-01");
    ok(await rules.commands.adminReserve(admin, { userId: ming.id, liftId: a01.id, startDate: "2026-12-11", endDate: "2026-12-14", note: "搬料" }));
    await retire(a01);

    const [row] = (await rules.queries.board(now, { startDate: "2026-12-10" })).rows;

    expect(row.cells).toHaveLength(14);
    expect(row.cells.filter((c) => c.canReserve || c.canManage)).toEqual([]);
    // 除役那天（今天 12/13）起的日子已經取消，是空格
    expect(filled(row)).toEqual([
      ["2026-12-11", "reserved", "王小明"],
      ["2026-12-12", "reserved", "王小明"],
    ]);
    expect(row.cells[1].reservation).toMatchObject({ note: "搬料", activeRange: { from: "2026-12-11", to: "2026-12-12" } });
  });

  it("和同一個廠區的其他車依車子現在的出廠序號一起排序，灰字的車號是當時的", async () => {
    const retired = await lift("SN-2", "A-09");
    await reserve(retired, "2026-12-09");
    await retire(retired);
    await lift("SN-10", "A-01");
    await lift("SN-1", "A-03");
    const board = await rules.queries.board(now, { startDate: "2026-12-08" });
    expect(board.rows.map((r) => [r.lift.serialNumber, r.code])).toEqual([
      ["SN-1", "A-03"],
      ["SN-2", "A-09"],
      ["SN-10", "A-01"],
    ]);
  });

  it("某一天的車況和可預約的自走車仍然不列出已除役的車", async () => {
    const a01 = await lift("SN-1", "A-01");
    await reserve(a01, "2026-12-09");
    await retire(a01);
    const b01 = await lift("SN-2", "B-01");

    expect((await rules.queries.dayStatus("2026-12-09")).map((d) => d.lift.id)).toEqual([b01.id]);
    expect((await rules.queries.availableLifts("2026-12-10")).map((l) => l.id)).toEqual([b01.id]);
    expect((await rules.queries.availableLiftsForRange({ from: "2026-12-10", to: "2026-12-14" })).map((l) => l.lift.id)).toEqual([b01.id]);
  });
});
