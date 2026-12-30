import { beforeEach, describe, expect, it } from "vitest";
import { resolvePlatformAccess, type Viewer } from "@/auth/platform";
import { createMemoryStore } from "@/reservation/memory-store";
import { createReservationRules, type ReservationRules } from "@/reservation/rules";
import type { CommandContext, Lift, Site, Trade, User } from "@/reservation/types";
import { loadUserPlatform, userViewRange } from "./user-view";
import { testSerialNumber } from "@/reservation/test-serial";

// 台灣時間 2026-12-13（日）早上 9 點
const earlier = new Date("2026-12-10T09:00:00+08:00");
const now = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now: earlier };
const expiresAt = now.getTime() + 60_000;

let rules: ReservationRules;

beforeEach(() => {
  rules = createReservationRules(createMemoryStore());
});

async function site(name: string): Promise<Site> {
  const result = await rules.commands.createSite(admin, { name });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

/** 出廠序號沒有指定時是「SN-車號」 */
async function lift(s: Site, code: string, serialNumber = `SN-${code}`): Promise<Lift> {
  const result = await rules.commands.createLift(admin, { siteId: s.id, serialNumber, code, name: `${code} 號車`, note: "" });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

async function user(name: string, trade: Trade = "partition"): Promise<User> {
  const result = await rules.commands.registerUser({ now: earlier }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade });
  if (!result.ok) throw new Error(result.error.message);
  const activated = await rules.commands.activateUser(admin, result.value.id);
  if (!activated.ok) throw new Error(activated.error.message);
  return activated.value;
}

async function reserve(u: User, l: Lift, date: string, at: Date = now, note?: string, endDate = date) {
  const result = await rules.commands.reserve(
    { actor: { type: "user", userId: u.id }, channel: "chat", now: at },
    { liftId: l.id, startDate: date, endDate, note },
  );
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

/** 管理者補登 u 在 date 使用 l，再由工務在 at 回報 l 未充電，記一筆違規給 u */
async function uncharged(reporter: User, u: User, l: Lift, date: string, at: Date = now) {
  const reserved = await rules.commands.adminReserve(admin, { userId: u.id, liftId: l.id, startDate: date, endDate: date });
  if (!reserved.ok) throw new Error(reserved.error.message);
  const ctx: CommandContext = { actor: { type: "user", userId: reporter.id }, channel: "chat", now: at };
  const preview = await rules.queries.previewUncharged(ctx, l.id);
  if (!preview.ok) throw new Error(preview.error.message);
  const result = await rules.commands.reportUncharged(ctx, { liftId: l.id, usageDate: preview.value.candidates[0].usageDate, userId: preview.value.candidates[0].user.id });
  if (!result.ok) throw new Error(result.error.message);
}

/** 用 LINE 登入平台的使用者，經過和平台相同的存取判斷 */
async function viewerOf(u: User): Promise<Viewer> {
  const access = await resolvePlatformAccess(rules, { kind: "line", userId: u.id, expiresAt });
  if (access.kind !== "ok") throw new Error(`不能使用平台：${access.kind}`);
  return access.viewer;
}

describe("使用者能看的日期", () => {
  const today = { from: "2026-12-13", to: "2026-12-13" };

  it("開始日可以選今天到 30 天後，最長 14 天，和聊天室相同", () => {
    expect(userViewRange("2026-12-13", "2026-12-13", now)).toEqual(today);
    expect(userViewRange("2026-12-20", "2026-12-22", now)).toEqual({ from: "2026-12-20", to: "2026-12-22" });
    expect(userViewRange("2027-01-12", "2027-01-25", now)).toEqual({ from: "2027-01-12", to: "2027-01-25" });
  });

  it("只有開始日時看那一天", () => {
    expect(userViewRange("2026-12-20", undefined, now)).toEqual({ from: "2026-12-20", to: "2026-12-20" });
  });

  it("過去、超過 30 天後、超過 14 天、結束日早於開始日、格式不對或沒有指定時，看今天一天", () => {
    expect(userViewRange("2026-12-12", "2026-12-14", now)).toEqual(today);
    expect(userViewRange("2027-01-13", "2027-01-13", now)).toEqual(today);
    expect(userViewRange("2026-12-13", "2026-12-27", now)).toEqual(today);
    expect(userViewRange("2026-12-20", "2026-12-19", now)).toEqual(today);
    expect(userViewRange("2026-13-01", "2026-13-01", now)).toEqual(today);
    expect(userViewRange("tomorrow", undefined, now)).toEqual(today);
    expect(userViewRange(undefined, "2026-12-20", now)).toEqual(today);
    expect(userViewRange(undefined, undefined, now)).toEqual(today);
  });
});

describe("使用者的唯讀平台", () => {
  it("可預約的自走車只列整段都可預約的車：有一天被預約、維修中、進場檢查中的都不列，但算進廠區的總台數", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const a03 = await lift(north, "A-03");
    const a04 = await lift(north, "A-04");
    const pending = await rules.commands.createLift(admin, { siteId: north.id, serialNumber: testSerialNumber(), name: "新車", note: "" });
    if (!pending.ok) throw new Error(pending.error.message);
    await rules.commands.setLiftStatus(admin, a02.id, "maintenance");
    await rules.commands.setLiftStatus(admin, a04.id, "retired");
    const ming = await user("王小明");
    const hua = await user("李小華");
    // 只卡住範圍的最後一天
    await reserve(hua, a01, "2026-12-17");

    const load = async (start: string, end: string) =>
      loadUserPlatform(rules, await viewerOf(ming), { start, end, site: String(north.id) }, now);
    const blocked = await load("2026-12-15", "2026-12-17");
    const free = await load("2026-12-15", "2026-12-16");

    expect(blocked.range).toEqual({ from: "2026-12-15", to: "2026-12-17" });
    expect(blocked.site).toEqual({ id: north.id, name: "北廠", total: 4, available: 1 });
    expect(blocked.lifts).toEqual([{ liftId: a03.id, serialNumber: "SN-A-03", name: "A-03 號車", reported: false }]);
    expect(free.site?.available).toBe(2);
    expect(free.lifts.map((l) => l.serialNumber)).toEqual(["SN-A-01", "SN-A-03"]);
  });

  it("還沒選廠區時不列車，列出每個有未除役自走車的廠區和這段日期的可預約台數", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    await site("空廠");
    const a01 = await lift(north, "A-01");
    await lift(north, "A-02");
    const b01 = await lift(south, "B-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await reserve(hua, a01, "2026-12-13");
    await reserve(hua, b01, "2026-12-13");

    const view = await loadUserPlatform(rules, await viewerOf(ming), {}, now);

    expect(view.site).toBeNull();
    expect(view.lifts).toEqual([]);
    expect(view.sites).toEqual([
      { id: north.id, name: "北廠", total: 2, available: 1 },
      { id: south.id, name: "南廠", total: 1, available: 0 },
    ]);
  });

  it("沒有指定廠區時用上次選的廠區；有指定時以指定的為準", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    await lift(north, "A-01");
    await lift(south, "B-01");
    const ming = await viewerOf(await user("王小明"));
    const rememberedSite = String(north.id);

    const remembered = await loadUserPlatform(rules, ming, { rememberedSite }, now);
    const picked = await loadUserPlatform(rules, ming, { site: String(south.id), rememberedSite }, now);

    expect(remembered.site?.name).toBe("北廠");
    expect(remembered.lifts.map((l) => l.serialNumber)).toEqual(["SN-A-01"]);
    expect(picked.site?.name).toBe("南廠");
  });

  it("指定或記住的廠區不認得、已停用時，當作還沒選廠區", async () => {
    const north = await site("北廠");
    const closed = await site("舊廠");
    await lift(north, "A-01");
    const disabled = await rules.commands.disableSite(admin, closed.id);
    if (!disabled.ok) throw new Error(disabled.error.message);
    const ming = await viewerOf(await user("王小明"));

    for (const input of [{ site: "999" }, { site: "999", rememberedSite: String(north.id) }, { site: String(closed.id) }, { rememberedSite: String(closed.id) }]) {
      const view = await loadUserPlatform(rules, ming, input, now);
      expect(view.site).toBeNull();
      expect(view.sites.map((s) => s.name)).toEqual(["北廠"]);
    }
  });

  it("自己在這段日期已經有的預約，只帶出落在這段日期裡的日子；別人的不算", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await reserve(ming, a01, "2026-12-14", now, undefined, "2026-12-16");
    await reserve(ming, a01, "2026-12-20");
    await reserve(hua, a02, "2026-12-16");

    const view = await loadUserPlatform(rules, await viewerOf(ming), { start: "2026-12-16", end: "2026-12-18", site: String(north.id) }, now);

    expect(view.held).toEqual([{ range: { from: "2026-12-16", to: "2026-12-16" }, serialNumber: "SN-A-01", siteName: "北廠" }]);
  });

  it("不帶出別人的名字、電話、工種、備註和報修內容，可預約的車只標示有待處理報修", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const ming = await user("王小明");
    const hua = await user("李小華", "public_works");
    await reserve(hua, a02, "2026-12-13", now, "別人的備註");
    const reported = await rules.commands.reportRepair(
      { actor: { type: "user", userId: hua.id }, channel: "chat", now },
      { liftId: a01.id, description: "煞車沒反應" },
    );
    if (!reported.ok) throw new Error(reported.error.message);

    const view = await loadUserPlatform(rules, await viewerOf(ming), { site: String(north.id) }, now);

    expect(view.lifts).toEqual([{ liftId: a01.id, serialNumber: "SN-A-01", name: "A-01 號車", reported: true }]);
    const sent = JSON.stringify(view);
    for (const secret of ["李小華", "0912345678", "public_works", "別人的備註", "煞車沒反應"]) expect(sent).not.toContain(secret);
  });

  it("我的預約只有自己今天以後的有效預約，看不到過去的預約和別人的預約", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const ming = await user("王小明");
    const hua = await user("李小華");
    // 過去的預約（在 12/10 預約 12/11）
    await reserve(ming, a01, "2026-12-11", earlier);
    const today = await reserve(ming, a01, "2026-12-13");
    const later = await reserve(ming, a01, "2026-12-20", now, "下午才用");
    await reserve(hua, a02, "2026-12-14");

    const view = await loadUserPlatform(rules, await viewerOf(ming), {}, now);

    expect(view.mine).toEqual([
      {
        id: today.id,
        date: "2026-12-13",
        endDate: "2026-12-13",
        activeDays: 1,
        serialNumber: "SN-A-01",
        name: "A-01 號車",
        siteName: "北廠",
        note: "",
        cancellable: false,
        endableEarly: false,
      },
      {
        id: later.id,
        date: "2026-12-20",
        endDate: "2026-12-20",
        activeDays: 1,
        serialNumber: "SN-A-01",
        name: "A-01 號車",
        siteName: "北廠",
        note: "下午才用",
        cancellable: true,
        endableEarly: false,
      },
    ]);
  });

  it("我的預約一段顯示成一筆，日期是有效的日子：提早結束後只到今天；管理者取消中間幾天後拆成兩筆", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    const ming = await user("王小明");
    const chat: CommandContext = { actor: { type: "user", userId: ming.id }, channel: "chat", now };
    const going = await rules.commands.reserve(chat, { liftId: a01.id, startDate: "2026-12-13", endDate: "2026-12-17" });
    if (!going.ok) throw new Error(going.error.message);
    const later = await rules.commands.reserve(chat, { liftId: a02.id, startDate: "2026-12-20", endDate: "2026-12-25" });
    if (!later.ok) throw new Error(later.error.message);

    const before = await loadUserPlatform(rules, await viewerOf(ming), {}, now);
    expect(before.mine.map((r) => [r.date, r.endDate, r.activeDays, r.cancellable, r.endableEarly])).toEqual([
      ["2026-12-13", "2026-12-17", 5, false, true],
      ["2026-12-20", "2026-12-25", 6, true, false],
    ]);

    expect((await rules.commands.endReservationEarly(chat, going.value.id)).ok).toBe(true);
    expect((await rules.commands.adminCancelReservation({ ...admin, now }, later.value.id, { from: "2026-12-22", to: "2026-12-23" })).ok).toBe(true);

    const after = await loadUserPlatform(rules, await viewerOf(ming), {}, now);
    expect(after.mine.map((r) => [r.date, r.endDate, r.activeDays, r.serialNumber])).toEqual([
      ["2026-12-13", "2026-12-13", 1, "SN-A-01"],
      ["2026-12-20", "2026-12-21", 2, "SN-A-02"],
      ["2026-12-24", "2026-12-25", 2, "SN-A-02"],
    ]);
  });

  it("指定過去的日期時看的是今天，不會帶出過去的預約", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const ming = await user("王小明");
    await reserve(ming, a01, "2026-12-11", earlier);

    const view = await loadUserPlatform(rules, await viewerOf(ming), { start: "2026-12-11", end: "2026-12-11", site: String(north.id) }, now);

    expect(view.range).toEqual({ from: "2026-12-13", to: "2026-12-13" });
    expect(view.lifts.map((l) => l.serialNumber)).toEqual(["SN-A-01"]);
    expect(view.held).toEqual([]);
  });

  it("可預約的自走車依出廠序號自然排序（數字部分照數值比）", async () => {
    const north = await site("北廠");
    await lift(north, "1", "19827");
    await lift(north, "2", "10");
    await lift(north, "3", "2");
    await lift(north, "4", "A10");
    await lift(north, "5", "A2");
    const ming = await user("王小明");

    const view = await loadUserPlatform(rules, await viewerOf(ming), { site: String(north.id) }, now);

    expect(view.lifts.map((l) => l.serialNumber)).toEqual(["2", "10", "19827", "A2", "A10"]);
  });

  it("我的預約、已有預約的提醒和本月違規用車子現在的出廠序號，修正序號後跟著變", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3", "TEMP-1");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await uncharged(worker, ming, a, "2026-12-12");
    await reserve(ming, a, "2026-12-20");
    const corrected = await rules.commands.correctLiftSerialNumber(admin, a.id, "19827");
    if (!corrected.ok) throw new Error(corrected.error.message);

    const view = await loadUserPlatform(rules, await viewerOf(ming), { start: "2026-12-20", end: "2026-12-20", site: String(north.id) }, now);

    expect(view.mine.map((r) => r.serialNumber)).toEqual(["19827"]);
    expect(view.held.map((h) => h.serialNumber)).toEqual(["19827"]);
    expect(view.uncharged.violations.map((v) => v.serialNumber)).toEqual(["19827"]);
  });

  it("系統管理員沒有自己的預約", async () => {
    await site("北廠");
    const access = await resolvePlatformAccess(rules, { kind: "system_admin", adminId: 1, username: "admin", expiresAt });
    if (access.kind !== "ok") throw new Error("setup failed");

    const view = await loadUserPlatform(rules, access.viewer, {}, now);

    expect(view.mine).toEqual([]);
  });

  it("本月的未充電違規：只有自己的，依使用日、有車（回報當時的廠區、車子現在的出廠序號）和回報時間，還有次數", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const b = await lift(north, "5");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const worker = await user("陳工務", "public_works");
    // 上個月的不算本月
    await uncharged(worker, ming, b, "2026-11-30", new Date("2026-12-01T09:00:00+08:00"));
    await uncharged(worker, ming, a, "2026-12-12");
    await uncharged(worker, hua, b, "2026-12-12");

    const view = await loadUserPlatform(rules, await viewerOf(ming), {}, now);
    const other = await loadUserPlatform(rules, await viewerOf(hua), {}, now);

    expect(view.uncharged).toEqual({
      month: "2026-12",
      count: 1,
      violations: [{ id: expect.any(Number), usageDate: "2026-12-12", siteName: "北廠", serialNumber: "SN-3", reportedAt: now }],
      fineReceived: false,
      // 上個月只帶年月和有沒有收訖，不帶違規明細和次數
      lastMonth: { month: "2026-11", fineReceived: false },
    });
    expect(other.uncharged.violations.map((v) => v.serialNumber)).toEqual(["SN-5"]);
  });

  it("本月沒有未充電違規時次數是 0；系統管理員沒有自己的違規，本月和上個月都沒有收訖標記", async () => {
    await site("北廠");
    const ming = await user("王小明");
    const access = await resolvePlatformAccess(rules, { kind: "system_admin", adminId: 1, username: "admin", expiresAt });
    if (access.kind !== "ok") throw new Error("setup failed");

    const view = await loadUserPlatform(rules, await viewerOf(ming), {}, now);
    const adminView = await loadUserPlatform(rules, access.viewer, {}, now);

    expect(view.uncharged).toEqual({ month: "2026-12", count: 0, violations: [], fineReceived: false, lastMonth: { month: "2026-11", fineReceived: false } });
    expect(adminView.uncharged).toEqual({ month: "2026-12", count: 0, violations: [], fineReceived: false, lastMonth: { month: "2026-11", fineReceived: false } });
  });

  it("本月的罰款收訖：被標記後看得到已收訖，取消後看不到；別人的標記不影響", async () => {
    const north = await site("北廠");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const worker = await user("陳工務", "public_works");
    for (const code of ["3", "5", "7"]) await uncharged(worker, ming, await lift(north, code), "2026-12-12");
    const fine = await rules.commands.markFineReceived({ ...admin, now }, { userId: ming.id, month: "2026-12" });
    if (!fine.ok) throw new Error(fine.error.message);

    expect((await loadUserPlatform(rules, await viewerOf(ming), {}, now)).uncharged).toMatchObject({ count: 3, fineReceived: true });
    expect((await loadUserPlatform(rules, await viewerOf(hua), {}, now)).uncharged.fineReceived).toBe(false);

    await rules.commands.cancelFineReceived({ ...admin, now }, fine.value.id, { reason: "按錯了" });
    expect((await loadUserPlatform(rules, await viewerOf(ming), {}, now)).uncharged.fineReceived).toBe(false);
  });

  /** ming 在 11 月、12 月各有 3 次違規，再加一位沒有違規的 hua */
  async function twoMonthsOfFines() {
    const north = await site("北廠");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const worker = await user("陳工務", "public_works");
    for (const code of ["3", "5", "7"]) {
      const l = await lift(north, code);
      await uncharged(worker, ming, l, "2026-11-30", new Date("2026-12-01T09:00:00+08:00"));
      await uncharged(worker, ming, l, "2026-12-12");
    }
    const mark = async (month: string) => {
      const fine = await rules.commands.markFineReceived({ ...admin, now }, { userId: ming.id, month });
      if (!fine.ok) throw new Error(fine.error.message);
      return fine.value;
    };
    const fines = async (u: User, at: Date = now) => {
      const { month, fineReceived, lastMonth } = (await loadUserPlatform(rules, await viewerOf(u), {}, at)).uncharged;
      return { month, fineReceived, lastMonth };
    };
    return { ming, hua, mark, fines };
  }

  it("上個月的罰款收訖：沒有標記時看不到，被標記後看得到已收訖，取消後看不到；別人的標記不影響", async () => {
    const { ming, hua, mark, fines } = await twoMonthsOfFines();
    const none = { month: "2026-12", fineReceived: false, lastMonth: { month: "2026-11", fineReceived: false } };
    expect(await fines(ming)).toEqual(none);

    const fine = await mark("2026-11");
    expect(await fines(ming)).toEqual({ ...none, lastMonth: { month: "2026-11", fineReceived: true } });
    expect(await fines(hua)).toEqual(none);

    await rules.commands.cancelFineReceived({ ...admin, now }, fine.id, { reason: "按錯了" });
    expect(await fines(ming)).toEqual(none);
  });

  it("本月和上個月都有罰款收訖標記時，兩個月都看得到已收訖", async () => {
    const { ming, mark, fines } = await twoMonthsOfFines();
    await mark("2026-11");
    await mark("2026-12");

    expect(await fines(ming)).toEqual({ month: "2026-12", fineReceived: true, lastMonth: { month: "2026-11", fineReceived: true } });
  });

  it("罰款收訖的月份以台灣時間為準：1 月時上個月是去年 12 月，跨年午夜前上個月還是 11 月", async () => {
    const { ming, mark, fines } = await twoMonthsOfFines();
    await mark("2026-12");

    expect(await fines(ming, new Date("2026-12-31T23:59:00+08:00"))).toEqual({
      month: "2026-12",
      fineReceived: true,
      lastMonth: { month: "2026-11", fineReceived: false },
    });
    expect(await fines(ming, new Date("2027-01-01T00:00:00+08:00"))).toEqual({
      month: "2027-01",
      fineReceived: false,
      lastMonth: { month: "2026-12", fineReceived: true },
    });
  });

  it("沒有平台權限的操作者（例如聊天室）讀不到", async () => {
    const ming = await user("王小明");
    const operator = { role: "user" as const, channel: "chat" as const, status: "active" as const, userId: ming.id };

    await expect(loadUserPlatform(rules, { operator }, {}, now)).rejects.toThrow("沒有平台權限");
  });
});
