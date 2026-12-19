import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { CommandContext, Lift, User } from "./types";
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

async function lift(code: string, name = `${code} 號車`): Promise<Lift> {
  const result = await rules.commands.createLift(admin, { siteId: await siteId(), serialNumber: testSerialNumber(), code, name, note: "" });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

async function user(name: string, status: "pending" | "active" = "active"): Promise<User> {
  const result = await rules.commands.registerUser({ now }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  if (status === "pending") return result.value;
  const activated = await rules.commands.activateUser(admin, result.value.id);
  if (!activated.ok) throw new Error(`setup failed: ${activated.error.message}`);
  return activated.value;
}

const as = (u: User, at: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, now: at });

describe("使用者預約", () => {
  it("已啟用的使用者可以預約一台空的自走車，送出即成立", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    const result = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    expect(result).toEqual({
      ok: true,
      value: expect.objectContaining({ startDate: "2026-12-14", endDate: "2026-12-14", liftId: a01.id, userId: ming.id, status: "active" }),
      notifications: [],
    });
  });

  it("預約會寫入操作紀錄，操作者是使用者本人", async () => {
    const a01 = await lift("A-01", "一號車");
    const ming = await user("王小明");

    const result = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });
    if (!result.ok) throw new Error("reserve failed");

    expect((await rules.queries.listAuditLog())[0]).toEqual(
      expect.objectContaining({
        occurredAt: now,
        actor: { type: "user", userId: ming.id },
        action: "reservation.created",
        target: { type: "reservation", id: result.value.id },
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
          note: "",
        },
      }),
    );
  });
});

describe("預約備註", () => {
  it("預約時可以附一段備註，去掉頭尾空白後存下；操作紀錄也記下備註", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    const result = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14", note: "  早上 7 點到場  " });
    if (!result.ok) throw new Error("reserve failed");

    expect(result.value.note).toBe("早上 7 點到場");
    expect((await rules.queries.listAuditLog())[0].summary).toEqual(expect.objectContaining({ note: "早上 7 點到場" }));
  });

  it("備註可以略過：沒有給或只有空白時，預約照樣成立，備註是空字串", async () => {
    const a01 = await lift("A-01");
    const b01 = await lift("B-01");
    const ming = await user("王小明");
    const hua = await user("李小華");

    const skipped = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });
    const blank = await rules.commands.reserve(as(hua), { liftId: b01.id, startDate: "2026-12-14", endDate: "2026-12-14", note: "   " });

    expect(skipped.ok && skipped.value.note).toBe("");
    expect(blank.ok && blank.value.note).toBe("");
  });

  it("備註超過 200 個字時擋下，不建立預約", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    const ok = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-15", endDate: "2026-12-15", note: "字".repeat(200) });
    const tooLong = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14", note: "字".repeat(201) });

    expect(ok.ok).toBe(true);
    expect(tooLong).toEqual({ ok: false, error: { code: "invalid_input", message: "備註最多 200 個字" } });
    expect((await rules.queries.dayStatus("2026-12-14"))[0].state).toBe("available");
  });

  it("備註顯示在我的預約和車況表", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14", note: "下午才用" });

    expect((await rules.queries.myReservations(ming.id, now)).map((m) => m.reservation.note)).toEqual(["下午才用"]);
    const board = await rules.queries.board(now);
    expect(board.rows[0].cells.find((c) => c.date === "2026-12-14")?.reservation?.note).toBe("下午才用");
  });
});

describe("預約前的檢查（聊天室問備註之前）", () => {
  it("可以預約時回傳 null，不會建立預約", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    expect(await rules.queries.checkReserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" })).toBeNull();
    expect((await rules.queries.dayStatus("2026-12-14"))[0].state).toBe("available");
  });

  it("不能預約時回傳和預約指令相同的原因", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    const input = { liftId: a01.id, startDate: "2026-12-14" , endDate: "2026-12-14" };
    const failed = await rules.commands.reserve(as(ming), input);

    expect(await rules.queries.checkReserve(as(ming), input)).toEqual(!failed.ok && failed.error);
    expect(await rules.queries.checkReserve(as(ming), { liftId: a01.id, startDate: "2027-01-13", endDate: "2027-01-13" })).toEqual(
      expect.objectContaining({ code: "date_out_of_range" }),
    );
    expect(await rules.queries.checkReserve(admin, input)).toEqual(expect.objectContaining({ code: "forbidden" }));
  });
});

describe("使用者的範圍限制：開始日今天到 30 天後，最長 14 天（Asia/Taipei）", () => {
  const startOutOfRange = { code: "date_out_of_range", message: "開始日只能選今天到 30 天後" };
  const tooLong = { code: "date_out_of_range", message: "一次最多預約 14 天" };

  it("當天任何時間都能從當天開始預約", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const lateNight = new Date("2026-12-13T23:59:59.999+08:00");

    expect((await rules.commands.reserve(as(ming, lateNight), { liftId: a01.id, startDate: "2026-12-13", endDate: "2026-12-13" })).ok).toBe(true);
  });

  it("只預約一天（開始日＝結束日）可以成立，有效天數是 1", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    const result = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-20", endDate: "2026-12-20" });

    expect(result.ok && [result.value.startDate, result.value.endDate, result.value.activeDays]).toEqual(["2026-12-20", "2026-12-20", 1]);
  });

  it("開始日 30 天後、結束日 43 天後（共 14 天）可以成立", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    const result = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2027-01-12", endDate: "2027-01-25" });

    expect(result.ok && result.value.activeDays).toBe(14);
  });

  it("開始日晚於 30 天後被擋", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    expect(await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2027-01-13", endDate: "2027-01-13" })).toEqual({
      ok: false,
      error: startOutOfRange,
    });
  });

  it("開始日早於今天被擋，不建立預約", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    expect(await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-12", endDate: "2026-12-14" })).toEqual({
      ok: false,
      error: startOutOfRange,
    });
    expect(await rules.queries.listAuditLog()).not.toContainEqual(expect.objectContaining({ action: "reservation.created" }));
  });

  it("超過 14 天被擋（開始日 + 14 天）", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    expect(await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-28" })).toEqual({
      ok: false,
      error: tooLong,
    });
    expect((await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-27" })).ok).toBe(true);
  });

  it("結束日早於開始日被擋", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    expect(await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-15", endDate: "2026-12-14" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "結束日不能早於開始日" },
    });
  });

  it("台灣時間午夜換日（UTC 16:00）：昨天不能再當開始日，最遠的開始日往後一天", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const justBefore = new Date("2026-12-13T15:59:59.999Z"); // 台灣 12/13 23:59:59.999
    const midnight = new Date("2026-12-13T16:00:00.000Z"); // 台灣 12/14 00:00

    expect((await rules.commands.reserve(as(ming, justBefore), { liftId: a01.id, startDate: "2027-01-13", endDate: "2027-01-13" })).ok).toBe(false);
    expect((await rules.commands.reserve(as(ming, midnight), { liftId: a01.id, startDate: "2026-12-13", endDate: "2026-12-13" })).ok).toBe(false);
    expect((await rules.commands.reserve(as(ming, midnight), { liftId: a01.id, startDate: "2027-01-13", endDate: "2027-01-13" })).ok).toBe(true);
  });

  it("跨月跨年、週末都照日曆日算", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    const result = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-26", endDate: "2027-01-08" });

    expect(result.ok && result.value.activeDays).toBe(14);
  });

  it.each(["2026-12-1", "2026-02-30", "tomorrow", ""])("日期格式不正確（%j）時拒絕", async (date) => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    expect(await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: date, endDate: date })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "日期格式不正確" },
    });
  });
});

describe("誰能預約", () => {
  it("待啟用的使用者不能預約", async () => {
    const a01 = await lift("A-01");
    const pending = await user("王小明", "pending");

    expect(await rules.commands.reserve(as(pending), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" })).toEqual({
      ok: false,
      error: { code: "user_not_active", message: "尚未啟用，請等管理者啟用後再預約" },
    });
  });

  it("已停用的使用者不能預約", async () => {
    const store = createMemoryStore();
    rules = createReservationRules(store);
    const a01 = await lift("A-01");
    // 停用的指令還沒有實作，直接把狀態寫進儲存
    const disabled = await store.users.insert({ lineUserId: "U-x", name: "離職的人", status: "disabled", role: "user", note: "", createdAt: now });

    expect(await rules.commands.reserve(as(disabled), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" })).toEqual({
      ok: false,
      error: { code: "user_not_active", message: "你的帳號已停用，如有需要請聯絡管理者" },
    });
  });

  it("管理者不能用這個指令預約（替使用者補登是另一個指令）", async () => {
    const a01 = await lift("A-01");

    expect((await rules.commands.reserve(admin, { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" })).ok).toBe(false);
  });
});

describe("哪台車能預約", () => {
  it("找不到的自走車", async () => {
    const ming = await user("王小明");

    expect(await rules.commands.reserve(as(ming), { liftId: 999, startDate: "2026-12-14", endDate: "2026-12-14" })).toEqual({
      ok: false,
      error: { code: "lift_not_found", message: "找不到這台自走車" },
    });
  });

  it.each([
    ["maintenance", "自走車 北廠 A-01 維修中，不能預約"],
    ["retired", "自走車 北廠 A-01 已除役，不能預約"],
  ] as const)("狀態是 %s 的自走車不能預約", async (status, message) => {
    const ming = await user("王小明");
    const a01 = await lift("A-01", "一號車");
    await rules.commands.setLiftStatus(admin, a01.id, status);

    expect(await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" })).toEqual({
      ok: false,
      error: { code: "lift_unavailable", message },
    });
  });
});

describe("一台車一天只屬於一個人", () => {
  it("同一台車同一天已被預約時拒絕，並說明被誰預約", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    expect(await rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" })).toEqual({
      ok: false,
      error: {
        code: "lift_taken",
        message: "自走車 北廠 A-01 在 12/14（一）已被王小明預約，請改選別台或換日期",
        blockedDates: ["2026-12-14"],
      },
    });
  });

  it("同一台車不同天可以分別被不同人預約", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    expect((await rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-15", endDate: "2026-12-15" })).ok).toBe(true);
  });

  it("同一位使用者同一天已預約別台車時，還可以再預約另一台", async () => {
    const a01 = await lift("A-01");
    const b01 = await lift("B-01");
    const ming = await user("王小明");
    await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    const result = await rules.commands.reserve(as(ming), { liftId: b01.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    expect(result.ok && result.value).toEqual(expect.objectContaining({ liftId: b01.id, userId: ming.id }));
    expect((await rules.queries.myReservations(ming.id, now)).map((r) => r.lift.id).sort()).toEqual([a01.id, b01.id].sort());
  });

  it("同一位使用者同一天可以預約不同廠區的自走車", async () => {
    const a01 = await lift("A-01");
    const south = await rules.commands.createSite(admin, { name: "南廠" });
    if (!south.ok) throw new Error("setup failed");
    const s01 = await rules.commands.createLift(admin, { siteId: south.value.id, serialNumber: testSerialNumber(), code: "S-01", name: "南一號", note: "" });
    if (!s01.ok) throw new Error("setup failed");
    const ming = await user("王小明");
    await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    const result = await rules.commands.reserve(as(ming), { liftId: s01.value.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    expect(result.ok && result.value).toEqual(expect.objectContaining({ liftId: s01.value.id, siteId: south.value.id }));
  });

  it("重複預約自己已經約好的同一台車時，說明已經預約過了", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    expect(await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" })).toEqual({
      ok: false,
      error: { code: "lift_taken", message: "你在 12/14（一）已經預約了自走車 北廠 A-01", blockedDates: ["2026-12-14"] },
    });
  });

  it("連續多天使用時，可以一天一天分別預約", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    for (const date of ["2026-12-14", "2026-12-15", "2026-12-16"]) {
      expect((await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: date, endDate: date })).ok).toBe(true);
    }
  });

  it("同時送出的兩筆預約搶同一台車同一天，只有一筆成功", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");

    const results = await Promise.all([
      rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" }),
      rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" }),
    ]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, error: expect.objectContaining({ code: "lift_taken" }) });
  });
});

describe("車況查詢", () => {
  async function setup() {
    const a01 = await lift("A-01", "一號車");
    const b01 = await lift("B-01", "二號車");
    const c01 = await lift("C-01", "三號車");
    await rules.commands.setLiftStatus(admin, c01.id, "maintenance");
    await rules.commands.setLiftStatus(admin, (await lift("Z-99", "舊車")).id, "retired");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });
    await rules.commands.reserve(as(hua), { liftId: b01.id, startDate: "2026-12-15", endDate: "2026-12-15" });
    await rules.commands.reserve(as(ming), { liftId: b01.id, startDate: "2026-12-27", endDate: "2026-12-27" });
    return { a01, b01, c01, ming, hua };
  }

  it("某一天的車況：列出每台未除役的自走車，依編號排序，已被預約的附上預約人", async () => {
    const { a01, b01, c01, ming } = await setup();

    expect(await rules.queries.dayStatus("2026-12-14")).toEqual([
      {
        lift: expect.objectContaining({ id: a01.id, code: "A-01" }),
        site: expect.objectContaining({ name: "北廠" }),
        state: "reserved",
        reservation: expect.objectContaining({ userId: ming.id, userName: "王小明" }),
      },
      { lift: expect.objectContaining({ id: b01.id, code: "B-01" }), site: expect.objectContaining({ name: "北廠" }), state: "available", reservation: null },
      { lift: expect.objectContaining({ id: c01.id, code: "C-01" }), site: expect.objectContaining({ name: "北廠" }), state: "maintenance", reservation: null },
    ]);
  });

  it("預約人顯示目前的名字", async () => {
    const { ming } = await setup();
    await rules.commands.updateUser(admin, ming.id, { name: "王大明", note: "" });

    const [a01] = await rules.queries.dayStatus("2026-12-14");
    expect(a01.reservation?.userName).toBe("王大明");
  });

  it("預約人帶出使用者目前的電話和工種，預約時不用重填；管理者修改後立刻反映", async () => {
    const { ming } = await setup();

    const [before] = await rules.queries.dayStatus("2026-12-14");
    expect(before.reservation).toEqual(expect.objectContaining({ userPhone: "0912345678", userTrade: "partition" }));

    await rules.commands.updateUser(admin, ming.id, { name: "王小明", note: "", phone: "0987654321", trade: "putty" });

    const board = await rules.queries.board(now);
    const cell = board.rows.find((r) => r.lift.code === "A-01")!.cells[board.dates.indexOf("2026-12-14")];
    expect(cell.reservation).toEqual(expect.objectContaining({ userPhone: "0987654321", userTrade: "putty" }));
  });

  it("車況表：自走車 × 從今天起 14 天，格子裡是預約人", async () => {
    await setup();

    const board = await rules.queries.board(now);

    expect(board.dates).toHaveLength(14);
    expect(board.dates[0]).toBe("2026-12-13");
    expect(board.dates.at(-1)).toBe("2026-12-26");
    expect(board.rows.map((r) => r.lift.code)).toEqual(["A-01", "B-01", "C-01"]);
    const cell = (code: string, date: string) => {
      const row = board.rows.find((r) => r.lift.code === code)!;
      const c = row.cells[board.dates.indexOf(date)];
      return c.state === "reserved" ? c.reservation!.userName : c.state;
    };
    expect(cell("A-01", "2026-12-13")).toBe("available");
    expect(cell("A-01", "2026-12-14")).toBe("王小明");
    expect(cell("B-01", "2026-12-15")).toBe("李小華");
    expect(cell("C-01", "2026-12-20")).toBe("maintenance");
  });

  it("車況表從台灣時間的今天開始", async () => {
    await setup();

    const board = await rules.queries.board(new Date("2026-12-13T16:00:00Z"));

    expect(board.dates[0]).toBe("2026-12-14");
    expect(board.dates.at(-1)).toBe("2026-12-27");
  });

  it("車況表翻頁：預設是第一段（今天起 14 天）；下一段每次翻 14 天，最遠到包含今天 + 43 天的那一段", async () => {
    await setup();

    const first = await rules.queries.board(now);
    expect(first).toMatchObject({ page: 0, lastPage: 3 });

    const second = await rules.queries.board(now, { page: 1 });
    expect(second.page).toBe(1);
    expect([second.dates[0], second.dates.at(-1)]).toEqual(["2026-12-27", "2027-01-09"]);
    // 第二段第一天是 12/27：李小華之外，王小明 12/27 的預約在這一段
    expect(second.rows.find((r) => r.lift.code === "B-01")!.cells[0].reservation?.userName).toBe("王小明");

    // 今天 + 43 天是 2027-01-25，落在第四段（2027-01-24 – 2027-02-06）
    const last = await rules.queries.board(now, { page: 3 });
    expect([last.dates[0], last.dates.at(-1)]).toEqual(["2027-01-24", "2027-02-06"]);
    expect(last.dates).toContain("2027-01-25");
  });

  it("車況表翻頁：最後一段之後不能再往後、第一段之前不能再往前；不認得的頁數當作第一段", async () => {
    await setup();

    expect((await rules.queries.board(now, { page: 4 })).page).toBe(3);
    expect((await rules.queries.board(now, { page: 99 })).dates[0]).toBe("2027-01-24");
    expect((await rules.queries.board(now, { page: -1 })).page).toBe(0);
    expect((await rules.queries.board(now, { page: Number.NaN })).page).toBe(0);
    expect((await rules.queries.board(now, { page: 1.5 })).page).toBe(0);
  });

  it("一段預約在車況表的每一天都顯示預約人；跨過兩段時兩段都顯示", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    // 12/23（三）– 12/30（三），跨過第一段（到 12/26）和第二段（12/27 起）
    const r = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-23", endDate: "2026-12-30" });
    if (!r.ok) throw new Error(r.error.message);

    const held = async (page: number) => {
      const board = await rules.queries.board(now, { page });
      return board.rows[0].cells.filter((c) => c.reservation?.userName === "王小明").map((c) => c.date);
    };
    expect(await held(0)).toEqual(["2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"]);
    expect(await held(1)).toEqual(["2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30"]);
  });

  it("可預約的自走車：那天沒有被預約、也不在維修中或已除役", async () => {
    await setup();

    expect((await rules.queries.availableLifts("2026-12-14")).map((l) => l.code)).toEqual(["B-01"]);
    expect((await rules.queries.availableLifts("2026-12-15")).map((l) => l.code)).toEqual(["A-01"]);
    expect((await rules.queries.availableLifts("2026-12-16")).map((l) => l.code)).toEqual(["A-01", "B-01"]);
  });
});

describe("一段日期：整段成立或整段失敗", () => {
  it("一段日期一次成立：範圍裡每一天在車況上都是這筆預約，操作紀錄只寫一筆並寫明日期範圍", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");

    const result = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-16" });
    if (!result.ok) throw new Error(result.error.message);

    const board = await rules.queries.board(now);
    const held = board.rows[0].cells.filter((c) => c.reservation?.id === result.value.id).map((c) => c.date);
    expect(held).toEqual(["2026-12-14", "2026-12-15", "2026-12-16"]);
    const created = (await rules.queries.listAuditLog()).filter((e) => e.action === "reservation.created");
    expect(created).toHaveLength(1);
    expect(created[0].summary).toEqual(expect.objectContaining({ startDate: "2026-12-14", endDate: "2026-12-16" }));
  });

  it("範圍裡有幾天車被別人預約：整段都沒有寫入，回傳卡住的日期", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-16", endDate: "2026-12-17" });

    const result = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-18" });

    expect(result).toEqual({
      ok: false,
      error: {
        code: "lift_taken",
        message: "自走車 北廠 A-01 在 12/16（三）–12/17（四）已被李小華預約，請改選別台或換日期",
        blockedDates: ["2026-12-16", "2026-12-17"],
      },
    });
    expect((await rules.queries.myReservations(ming.id, now))).toEqual([]);
    expect((await rules.queries.dayStatus("2026-12-14"))[0].state).toBe("available");
    expect((await rules.queries.listAuditLog()).filter((e) => e.action === "reservation.created")).toHaveLength(1);
  });

  it("同一個人在重疊的日期預約第二台車：整段成立，兩台車那幾天都是他的", async () => {
    const a01 = await lift("A-01");
    const b01 = await lift("B-01");
    const ming = await user("王小明");
    await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-16" });

    const result = await rules.commands.reserve(as(ming), { liftId: b01.id, startDate: "2026-12-16", endDate: "2026-12-20" });

    expect(result.ok && [result.value.startDate, result.value.endDate]).toEqual(["2026-12-16", "2026-12-20"]);
    const day16 = await rules.queries.dayStatus("2026-12-16");
    expect(day16.map((d) => [d.lift.code, d.state, d.reservation?.userId])).toEqual([
      ["A-01", "reserved", ming.id],
      ["B-01", "reserved", ming.id],
    ]);
  });

  it("車被別人預約的日子和自己已預約這台車的日子都卡住時，回傳全部卡住的日期；自己預約別台車的日子不算", async () => {
    const a01 = await lift("A-01");
    const b01 = await lift("B-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });
    await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-16", endDate: "2026-12-16" });
    await rules.commands.reserve(as(ming), { liftId: b01.id, startDate: "2026-12-17", endDate: "2026-12-17" });

    const result = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-18" });

    expect(result).toEqual({
      ok: false,
      error: {
        code: "lift_taken",
        message: "自走車 北廠 A-01 在 12/14（一）已被李小華預約，請改選別台或換日期；你在 12/16（三）已經預約了自走車 北廠 A-01",
        blockedDates: ["2026-12-14", "2026-12-16"],
      },
    });
  });

  it("前一段結束的隔天可以接著預約下一段", async () => {
    const a01 = await lift("A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-16" });

    expect((await rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-17", endDate: "2026-12-20" })).ok).toBe(true);
  });
});

describe("某段日期整段都可以預約的車（選車卡片）", () => {
  it("排除範圍裡任何一天被預約、維修中、已除役的車；有待處理報修的車照樣列出並帶上件數", async () => {
    const a01 = await lift("A-01");
    const b01 = await lift("B-01");
    const c01 = await lift("C-01");
    const d01 = await lift("D-01");
    const e01 = await lift("E-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-18", endDate: "2026-12-18" });
    await rules.commands.setLiftStatus(admin, b01.id, "maintenance");
    await rules.commands.setLiftStatus(admin, c01.id, "retired");
    await rules.commands.reportRepair(as(ming), { liftId: d01.id, description: "異音" });
    // 範圍外的預約不影響
    await rules.commands.reserve(as(ming), { liftId: e01.id, startDate: "2026-12-20", endDate: "2026-12-21" });

    const lifts = await rules.queries.availableLiftsForRange({ from: "2026-12-15", to: "2026-12-18" });

    expect(lifts.map((l) => [l.lift.code, l.site.name, l.openRepairs])).toEqual([
      ["D-01", "北廠", 1],
      ["E-01", "北廠", 0],
    ]);
  });

  it("可以只看某個廠區；日期不對時是空的", async () => {
    const a01 = await lift("A-01");
    const south = await rules.commands.createSite(admin, { name: "南廠" });
    if (!south.ok) throw new Error("setup failed");
    await rules.commands.createLift(admin, { siteId: south.value.id, serialNumber: testSerialNumber(), code: "S-01", name: "南廠一號", note: "" });

    expect((await rules.queries.availableLiftsForRange({ from: "2026-12-15", to: "2026-12-16" }, { siteId: a01.siteId })).map((l) => l.lift.code)).toEqual(["A-01"]);
    expect(await rules.queries.availableLiftsForRange({ from: "2026-12-16", to: "2026-12-15" })).toEqual([]);
    expect(await rules.queries.availableLiftsForRange({ from: "bad", to: "2026-12-15" })).toEqual([]);
  });
});
