// 預約列表和車況表（#176）帶出的改派經過（#174）和來源（建立、改派、拆出，#175）：執行預約、改派、取消的指令，再從預約列表的查詢看結果。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationListQuery, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, CommandResult, DateRange, Lift, Reservation, Site, User } from "./types";

const now = new Date("2026-12-15T10:00:00+08:00");
const systemAdmin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

let store: Store;
let rules: ReservationRules;
let north: Site;
let a: Lift, b: Lift, c: Lift;
let ming: User;

function must<T>(result: CommandResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

async function lift(site: Site, code: string): Promise<Lift> {
  return must(await rules.commands.createLift(systemAdmin, { siteId: site.id, serialNumber: `SN-${code}`, code, name: code, note: "" }));
}

async function person(name: string): Promise<User> {
  const user = must(await rules.commands.registerUser({ now }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" }));
  return must(await rules.commands.activateUser(systemAdmin, user.id));
}

beforeEach(async () => {
  store = createMemoryStore();
  rules = createReservationRules(store);
  north = await store.sites.insert({ name: "北廠", status: "active" });
  const south = await store.sites.insert({ name: "南廠", status: "active" });
  a = await lift(north, "A");
  b = await lift(north, "B");
  c = await lift(south, "C");
  ming = await person("王小明");
});

const days = (from: number, to = from): DateRange => ({ from: `2026-12-${from}`, to: `2026-12-${to}` });

/** 12/26–12/31 的 A 車 */
async function reserve(range = days(26, 31)): Promise<Reservation> {
  return must(await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a.id, startDate: range.from, endDate: range.to }));
}

const reassign = async (id: number, to: Lift, range?: DateRange, ctx = systemAdmin) => must(await rules.commands.reassignReservation(ctx, id, to.id, range));
const cancel = async (id: number, range?: DateRange) => must(await rules.commands.adminCancelReservation(systemAdmin, id, range));

async function rowOf(id: number, query: ReservationListQuery = {}) {
  const { rows } = await rules.queries.reservationList(query);
  const row = rows.find((r) => r.reservation.id === id);
  if (!row) throw new Error(`列表裡沒有預約 ${id}`);
  return row;
}

const historyOf = async (id: number, query?: ReservationListQuery) => (await rowOf(id, query)).reassignments;

/** 來源和建立、改派或拆出的人 */
async function originOf(id: number, query?: ReservationListQuery) {
  const { origin, createdByName } = await rowOf(id, query);
  return [origin, createdByName];
}

async function manager(name: string): Promise<CommandContext> {
  const user = await person(name);
  must(await rules.commands.changeUserRole(systemAdmin, user.id, "manager"));
  return { actor: { type: "user", userId: user.id }, channel: "platform", now };
}

/** 由新到舊的「原車 → 新車 日期」 */
async function brief(id: number, query?: ReservationListQuery) {
  const { moved, movedOut } = await historyOf(id, query);
  const text = (r: (typeof moved)[number]) => `${r.fromLabel} → ${r.toLabel} ${r.days.from.slice(8)}-${r.days.to.slice(8)}`;
  return { moved: moved.map(text), movedOut: movedOut.map(text) };
}

const none = { moved: [], movedOut: [] };

describe("整段改派", () => {
  it("沒改派過的預約沒有改派經過", async () => {
    expect(await brief((await reserve()).id)).toEqual(none);
  });

  it("改派一次、兩次，以及改派回原本的車，每次都算換車，由新到舊", async () => {
    const r = await reserve();
    await reassign(r.id, b);
    expect(await brief(r.id)).toEqual({ moved: ["北廠 SN-A → 北廠 SN-B 26-31"], movedOut: [] });

    await reassign(r.id, a);
    expect(await brief(r.id)).toEqual({ moved: ["北廠 SN-B → 北廠 SN-A 26-31", "北廠 SN-A → 北廠 SN-B 26-31"], movedOut: [] });
  });

  it("改派前後的車都用「當時的廠區＋車子現在的出廠序號」稱呼，用指令修正過序號的車顯示新的序號（#266）", async () => {
    const r = await reserve();
    await reassign(r.id, c);
    must(await rules.commands.correctLiftSerialNumber(systemAdmin, a.id, "19827"));
    must(await rules.commands.correctLiftSerialNumber(systemAdmin, c.id, "20311"));

    expect(await brief(r.id)).toEqual({ moved: ["北廠 19827 → 南廠 20311 26-31"], movedOut: [] });
  });
});

describe("只改派其中幾天", () => {
  it("改派開頭幾天：新預約是換車，原預約是改派出去", async () => {
    const r = await reserve();
    const { reassigned, split } = await reassign(r.id, c, days(26, 27));

    expect(split).toBeNull();
    expect(await brief(reassigned.id)).toEqual({ moved: ["北廠 SN-A → 南廠 SN-C 26-27"], movedOut: [] });
    expect(await brief(r.id)).toEqual({ moved: [], movedOut: ["北廠 SN-A → 南廠 SN-C 26-27"] });
  });

  it("改派結尾幾天：新預約是換車，原預約是改派出去", async () => {
    const r = await reserve();
    const { reassigned, split } = await reassign(r.id, c, days(30, 31));

    expect(split).toBeNull();
    expect(await brief(reassigned.id)).toEqual({ moved: ["北廠 SN-A → 南廠 SN-C 30-31"], movedOut: [] });
    expect(await brief(r.id)).toEqual({ moved: [], movedOut: ["北廠 SN-A → 南廠 SN-C 30-31"] });
  });

  it("改派中間幾天：從沒換過車、只是被拆出來的後半段沒有改派經過", async () => {
    const r = await reserve();
    const { reassigned, split } = await reassign(r.id, c, days(28, 29));

    expect(await brief(reassigned.id)).toEqual({ moved: ["北廠 SN-A → 南廠 SN-C 28-29"], movedOut: [] });
    expect(await brief(r.id)).toEqual({ moved: [], movedOut: ["北廠 SN-A → 南廠 SN-C 28-29"] });
    expect(await brief(split!.id)).toEqual(none);
  });

  it("先整段改派再改派中間幾天：三筆都帶著拆段之前的改派", async () => {
    const r = await reserve();
    await reassign(r.id, b);
    const { reassigned, split } = await reassign(r.id, c, days(28, 29));

    expect(await brief(reassigned.id)).toEqual({ moved: ["北廠 SN-B → 南廠 SN-C 28-29", "北廠 SN-A → 北廠 SN-B 26-31"], movedOut: [] });
    expect(await brief(r.id)).toEqual({ moved: ["北廠 SN-A → 北廠 SN-B 26-31"], movedOut: ["北廠 SN-B → 南廠 SN-C 28-29"] });
    expect(await brief(split!.id)).toEqual({ moved: ["北廠 SN-A → 北廠 SN-B 26-31"], movedOut: [] });
  });

  it("改派出去的日子之後再改派或取消，原預約的內容不變", async () => {
    const r = await reserve();
    const { reassigned } = await reassign(r.id, c, days(28, 29));
    const before = await historyOf(r.id);

    await reassign(reassigned.id, b);
    expect(await historyOf(r.id)).toEqual(before);
    await cancel(reassigned.id);
    expect(await historyOf(r.id)).toEqual(before);
    expect((await brief(reassigned.id)).moved).toEqual(["南廠 SN-C → 北廠 SN-B 28-29", "北廠 SN-A → 南廠 SN-C 28-29"]);
  });

  it("同一筆改派出去好幾次時全部列出，由新到舊", async () => {
    const r = await reserve();
    await reassign(r.id, c, days(31));
    await reassign(r.id, b, days(30));

    expect(await brief(r.id)).toEqual({ moved: [], movedOut: ["北廠 SN-A → 北廠 SN-B 30-30", "北廠 SN-A → 南廠 SN-C 31-31"] });
  });

  it("拆段之後原預約才發生的改派，不會出現在拆出來的預約上", async () => {
    const r = await reserve();
    const { reassigned, split } = await reassign(r.id, c, days(28, 29));
    await reassign(r.id, b);

    expect((await brief(r.id)).moved).toEqual(["北廠 SN-A → 北廠 SN-B 26-27"]);
    expect((await brief(reassigned.id)).moved).toEqual(["北廠 SN-A → 南廠 SN-C 28-29"]);
    expect(await brief(split!.id)).toEqual(none);
  });

  it("拆了好幾層時一路往上追到最初的預約", async () => {
    const r = await reserve();
    await reassign(r.id, b);
    const { split } = await cancel(r.id, days(27));
    await reassign(split!.id, a);
    const { reassigned } = await reassign(split!.id, c, days(31));

    expect((await brief(reassigned.id)).moved).toEqual(["北廠 SN-A → 南廠 SN-C 31-31", "北廠 SN-B → 北廠 SN-A 28-31", "北廠 SN-A → 北廠 SN-B 26-31"]);
  });
});

describe("取消", () => {
  it("取消中間幾天而拆出來的後半段，帶著拆段之前的改派", async () => {
    const r = await reserve();
    await reassign(r.id, b);
    const { split } = await cancel(r.id, days(28, 29));

    expect(await brief(split!.id)).toEqual({ moved: ["北廠 SN-A → 北廠 SN-B 26-31"], movedOut: [] });
  });

  it("已取消的預約仍有改派經過", async () => {
    const r = await reserve();
    await reassign(r.id, b);
    await cancel(r.id);

    expect(await brief(r.id)).toEqual({ moved: ["北廠 SN-A → 北廠 SN-B 26-31"], movedOut: [] });
  });
});

describe("稱呼和查詢", () => {
  it("車子之後換廠區、換車號，仍是改派當時的廠區；出廠序號用車子現在的（修正過序號也一樣）", async () => {
    const r = await reserve();
    await reassign(r.id, b);
    const east = await store.sites.insert({ name: "東廠", status: "active" });
    await store.lifts.update(a.id, { siteId: east.id, code: "E-9", serialNumber: "19827" });
    await store.lifts.update(b.id, { siteId: east.id, code: "E-8" });

    expect((await brief(r.id)).moved).toEqual(["北廠 19827 → 北廠 SN-B 26-31"]);
  });

  it("帶出時間和改派人：使用者是目前的名字，系統管理員顯示「系統管理員」", async () => {
    const boss = await person("陳經理");
    must(await rules.commands.changeUserRole(systemAdmin, boss.id, "manager"));
    const r = await reserve();
    await reassign(r.id, b);
    const later = new Date(now.getTime() + 3_600_000);
    await reassign(r.id, a, undefined, { actor: { type: "user", userId: boss.id }, channel: "platform", now: later });

    expect((await historyOf(r.id)).moved.map((m) => [m.actorName, m.at])).toEqual([
      ["陳經理", later],
      ["系統管理員", now],
    ]);
  });

  it("原預約被篩選條件排除時，拆出來的預約仍帶出完整經過", async () => {
    const r = await reserve();
    await reassign(r.id, b);
    const { reassigned } = await reassign(r.id, c, days(28, 29));
    const query = { liftId: c.id };

    expect((await rules.queries.reservationList(query)).rows.map((row) => row.reservation.id)).toEqual([reassigned.id]);
    expect((await brief(reassigned.id, query)).moved).toEqual(["北廠 SN-B → 南廠 SN-C 28-29", "北廠 SN-A → 北廠 SN-B 26-31"]);
  });

  it("以天為單位的舊紀錄只有 date、沒有車號和出廠序號時，日期用那一天，出廠序號用這台車現在的", async () => {
    const r = await reserve(days(26));
    await store.auditLog.append({
      occurredAt: now,
      actor: systemAdmin.actor,
      actorRole: "system_admin",
      channel: "platform",
      action: "reservation.reassigned",
      target: { type: "reservation", id: r.id },
      summary: { date: "2026-12-26", before: { liftId: b.id, siteId: north.id }, after: { liftId: a.id, siteId: north.id } },
    });

    expect((await brief(r.id)).moved).toEqual(["北廠 SN-B → 北廠 SN-A 26-26"]);
  });

  it("來源預約和操作紀錄整頁各查一次，不隨筆數增加", async () => {
    for (const day of [16, 17, 18]) await reassign((await reserve(days(day))).id, b);
    const sources = vi.spyOn(store.reservations, "splitSources");
    const audit = vi.spyOn(store.auditLog, "list");

    expect((await rules.queries.reservationList()).rows).toHaveLength(3);
    expect([sources.mock.calls.length, audit.mock.calls.length]).toEqual([1, 1]);
  });

  it.each(["來源預約", "操作紀錄"])("讀不到%s時，預約列表照常列出預約、改派留白，錯誤寫進伺服器記錄", async (what) => {
    const r = await reserve();
    await reassign(r.id, b);
    const failure = new Error("讀不到");
    if (what === "來源預約") vi.spyOn(store.reservations, "splitSources").mockRejectedValue(failure);
    else vi.spyOn(store.auditLog, "list").mockRejectedValue(failure);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await brief(r.id)).toEqual(none);
    expect(logged).toHaveBeenCalledWith("[reservation] 讀取改派經過失敗", failure);
    logged.mockRestore();
  });
});

describe("車況表的改派經過（#176）", () => {
  /** 車況表上每筆預約的改派經過；同一筆預約的每一格都要相同 */
  async function onBoard() {
    const { rows } = await rules.queries.board(now);
    const byId = new Map<number, unknown>();
    for (const { reservation: r } of rows.flatMap((row) => row.cells)) {
      if (!r) continue;
      if (byId.has(r.id)) expect(r.reassignments).toEqual(byId.get(r.id));
      byId.set(r.id, r.reassignments);
    }
    return byId;
  }

  it("和預約列表相同：先整段改派再改派中間幾天，三筆都一樣；沒有改派過的是空的", async () => {
    const r = await reserve(days(20, 25));
    await reassign(r.id, b);
    const { reassigned, split } = await reassign(r.id, c, days(22, 23), await manager("陳經理"));
    const plain = await reserve(days(26));

    const board = await onBoard();

    expect([...board.keys()].sort((x, y) => x - y)).toEqual([r.id, reassigned.id, split!.id, plain.id]);
    for (const [id, history] of board) expect(history).toEqual(await historyOf(id));
    expect((await historyOf(reassigned.id)).moved).toHaveLength(2);
    expect(board.get(plain.id)).toEqual({ moved: [], movedOut: [] });
  });

  it("原預約不在這一段日期裡時，仍帶出完整經過", async () => {
    const r = must(
      await rules.commands.adminReserve(systemAdmin, { userId: ming.id, liftId: a.id, startDate: "2026-12-12", endDate: "2026-12-16" }),
    );
    await reassign(r.id, b);
    const { reassigned } = await reassign(r.id, c, days(15, 16));

    const board = await onBoard();

    expect([...board.keys()]).toEqual([reassigned.id]);
    expect(board.get(reassigned.id)).toEqual(await historyOf(reassigned.id));
    expect((await historyOf(reassigned.id)).moved).toHaveLength(2);
  });

  it("來源預約和操作紀錄整段各查一次，不隨格子或預約筆數增加，跨好幾天的預約只問一次", async () => {
    const ids: number[] = [];
    for (const range of [days(16, 18), days(19, 21), days(22)]) {
      const r = await reserve(range);
      await reassign(r.id, b);
      ids.push(r.id);
    }
    const sources = vi.spyOn(store.reservations, "splitSources");
    const audit = vi.spyOn(store.auditLog, "list");

    await rules.queries.board(now);

    expect(sources.mock.calls).toEqual([[ids]]);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it("讀不到操作紀錄時，車況表照常列出預約、改派留白", async () => {
    const r = await reserve(days(20, 21));
    await reassign(r.id, b);
    vi.spyOn(store.auditLog, "list").mockRejectedValue(new Error("讀不到"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect([...(await onBoard())]).toEqual([[r.id, { moved: [], movedOut: [] }]]);
    logged.mockRestore();
  });
});

describe("來源", () => {
  it("使用者自己預約的和管理者補登的都是建立", async () => {
    const own = must(
      await rules.commands.reserve({ actor: { type: "user", userId: ming.id }, now }, { liftId: a.id, startDate: "2026-12-20", endDate: "2026-12-21" }),
    );
    const byManager = await reserve();

    expect(await originOf(own.id)).toEqual(["created", "王小明"]);
    expect(await originOf(byManager.id)).toEqual(["created", "系統管理員"]);
  });

  it("只改派開頭、中間、結尾幾天：新車上的新預約是改派，名字是改派的管理者；原預約仍是建立", async () => {
    const chen = await manager("陳經理");
    const r = await reserve();
    const ids: number[] = [];
    // 改派中間那天之後，後半段已經拆出去，所以先改派頭尾
    for (const range of [days(26), days(31), days(28)]) ids.push((await reassign(r.id, c, range, chen)).reassigned.id);

    for (const id of ids) expect(await originOf(id)).toEqual(["reassigned", "陳經理"]);
    expect(await originOf(r.id)).toEqual(["created", "系統管理員"]);
  });

  it("改派中間幾天而拆出來的後半段是拆出，名字是改派的管理者", async () => {
    const r = await reserve();
    const { split } = await reassign(r.id, c, days(28, 29), await manager("陳經理"));

    expect(await originOf(split!.id)).toEqual(["split", "陳經理"]);
  });

  it("取消中間幾天而拆出來的後半段是拆出，名字是取消的管理者", async () => {
    const r = await reserve();
    const { split } = must(await rules.commands.adminCancelReservation(await manager("陳經理"), r.id, days(28, 29)));

    expect(await originOf(split!.id)).toEqual(["split", "陳經理"]);
  });

  it("整段改派不改變來源：建立的、改派的、拆出的都維持原本的來源和名字", async () => {
    const r = await reserve();
    const { reassigned, split } = await reassign(r.id, c, days(28, 29), await manager("陳經理"));
    const lin = await manager("林經理");
    for (const id of [r.id, reassigned.id, split!.id]) await reassign(id, b, undefined, lin);

    expect(await originOf(r.id)).toEqual(["created", "系統管理員"]);
    expect(await originOf(reassigned.id)).toEqual(["reassigned", "陳經理"]);
    expect(await originOf(split!.id)).toEqual(["split", "陳經理"]);
  });

  it("原預約被篩選條件排除時，來源仍然正確", async () => {
    const { reassigned } = await reassign((await reserve()).id, c, days(28, 29));

    expect(await originOf(reassigned.id, { liftId: c.id })).toEqual(["reassigned", "系統管理員"]);
  });

  it("讀不到操作紀錄時，拆段產生的預約一律當作拆出，不會誤寫成建立", async () => {
    const r = await reserve();
    const { reassigned, split } = await reassign(r.id, c, days(28, 29));
    vi.spyOn(store.auditLog, "list").mockRejectedValue(new Error("讀不到"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await originOf(r.id)).toEqual(["created", "系統管理員"]);
    expect(await originOf(reassigned.id)).toEqual(["split", "系統管理員"]);
    expect(await originOf(split!.id)).toEqual(["split", "系統管理員"]);
    logged.mockRestore();
  });
});
