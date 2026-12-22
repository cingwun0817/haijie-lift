import { beforeEach, describe, expect, it } from "vitest";
import { resolvePlatformAccess, type Viewer } from "@/auth/platform";
import { createMemoryStore } from "@/reservation/memory-store";
import { createReservationRules, type ReservationRules } from "@/reservation/rules";
import type { CommandContext, Lift, Site, Trade, User } from "@/reservation/types";
import { loadUserPlatform, userViewDate } from "./user-view";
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

async function lift(s: Site, code: string): Promise<Lift> {
  const result = await rules.commands.createLift(admin, { siteId: s.id, serialNumber: testSerialNumber(), code, name: `${code} 號車`, note: "" });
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

async function reserve(u: User, l: Lift, date: string, at: Date = now, note?: string) {
  const result = await rules.commands.reserve(
    { actor: { type: "user", userId: u.id }, channel: "chat", now: at },
    { liftId: l.id, startDate: date, endDate: date, note },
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
  const result = await rules.commands.reportUncharged(ctx, { liftId: l.id, usageDate: preview.value.usageDate, userId: preview.value.user.id });
  if (!result.ok) throw new Error(result.error.message);
}

/** 用 LINE 登入平台的使用者，經過和平台相同的存取判斷 */
async function viewerOf(u: User): Promise<Viewer> {
  const access = await resolvePlatformAccess(rules, { kind: "line", userId: u.id, expiresAt });
  if (access.kind !== "ok") throw new Error(`不能使用平台：${access.kind}`);
  return access.viewer;
}

describe("使用者能看的日期", () => {
  it("可以看今天到 14 天後的任何一天", () => {
    expect(userViewDate("2026-12-13", now)).toBe("2026-12-13");
    expect(userViewDate("2026-12-20", now)).toBe("2026-12-20");
    expect(userViewDate("2026-12-27", now)).toBe("2026-12-27");
  });

  it("過去的日期看不到，一律改看今天", () => {
    expect(userViewDate("2026-12-12", now)).toBe("2026-12-13");
    expect(userViewDate("2025-01-01", now)).toBe("2026-12-13");
  });

  it("超過 14 天後、格式不對或沒有指定時看今天", () => {
    expect(userViewDate("2026-12-28", now)).toBe("2026-12-13");
    expect(userViewDate("2026-13-01", now)).toBe("2026-12-13");
    expect(userViewDate("tomorrow", now)).toBe("2026-12-13");
    expect(userViewDate(undefined, now)).toBe("2026-12-13");
  });
});

describe("使用者的唯讀平台", () => {
  it("看某天的車況：每台未除役的車的狀態、預約人的名字，可以依廠區篩選", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    const a01 = await lift(north, "A-01");
    const a02 = await lift(north, "A-02");
    await lift(south, "B-01");
    await rules.commands.setLiftStatus(admin, a02.id, "maintenance");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await reserve(hua, a01, "2026-12-15");

    const view = await loadUserPlatform(rules, await viewerOf(ming), { date: "2026-12-15", site: String(north.id) }, now);

    expect(view.date).toBe("2026-12-15");
    expect(view.siteId).toBe(north.id);
    expect(view.sites).toEqual([
      { id: north.id, name: "北廠" },
      { id: south.id, name: "南廠" },
    ]);
    expect(view.days).toEqual([
      { liftId: a01.id, code: "A-01", name: "A-01 號車", siteName: "北廠", state: "reserved", holderName: "李小華", mine: false, reported: false },
      { liftId: a02.id, code: "A-02", name: "A-02 號車", siteName: "北廠", state: "maintenance", holderName: null, mine: false, reported: false },
    ]);
  });

  it("進場檢查中（還沒有車號）的車標示進場檢查中，不會被當成可預約", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const created = await rules.commands.createLift(admin, { siteId: north.id, serialNumber: testSerialNumber(), name: "新車", note: "" });
    if (!created.ok) throw new Error(created.error.message);
    const ming = await user("王小明");

    const view = await loadUserPlatform(rules, await viewerOf(ming), { date: "2026-12-15" }, now);

    expect(view.days.map((d) => ({ liftId: d.liftId, code: d.code, state: d.state }))).toEqual([
      { liftId: a01.id, code: "A-01", state: "available" },
      { liftId: created.value.id, code: null, state: "pending_check" },
    ]);
  });

  it("不認得的廠區當作全部", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    await lift(north, "A-01");
    await lift(south, "B-01");
    const ming = await user("王小明");

    const view = await loadUserPlatform(rules, await viewerOf(ming), { site: "999" }, now);

    expect(view.siteId).toBeNull();
    expect(view.days.map((d) => d.code)).toEqual(["A-01", "B-01"]);
  });

  it("車況不帶出預約人的電話、工種，也看不到報修內容，只標示有待處理報修", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await reserve(hua, a01, "2026-12-13", now, "別人的備註");
    const reported = await rules.commands.reportRepair(
      { actor: { type: "user", userId: hua.id }, channel: "chat", now },
      { liftId: a01.id, description: "煞車沒反應" },
    );
    if (!reported.ok) throw new Error(reported.error.message);

    const view = await loadUserPlatform(rules, await viewerOf(ming), {}, now);

    expect(view.days).toHaveLength(1);
    expect(view.days[0].reported).toBe(true);
    expect(Object.keys(view.days[0]).sort()).toEqual(["code", "holderName", "liftId", "mine", "name", "reported", "siteName", "state"]);
    expect(JSON.stringify(view)).not.toContain("0912345678");
    expect(JSON.stringify(view)).not.toContain("煞車沒反應");
    // 別人預約的備註只有管理者看得到
    expect(JSON.stringify(view)).not.toContain("別人的備註");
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
        code: "A-01",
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
        code: "A-01",
        name: "A-01 號車",
        siteName: "北廠",
        note: "下午才用",
        cancellable: true,
        endableEarly: false,
      },
    ]);
    expect(view.days.find((d) => d.liftId === a01.id)).toMatchObject({ holderName: "王小明", mine: true });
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
    expect(after.mine.map((r) => [r.date, r.endDate, r.activeDays, r.code])).toEqual([
      ["2026-12-13", "2026-12-13", 1, "A-01"],
      ["2026-12-20", "2026-12-21", 2, "A-02"],
      ["2026-12-24", "2026-12-25", 2, "A-02"],
    ]);
  });

  it("指定過去的日期時看的是今天的車況，不會帶出過去的預約", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await reserve(hua, a01, "2026-12-11", earlier);

    const view = await loadUserPlatform(rules, await viewerOf(ming), { date: "2026-12-11" }, now);

    expect(view.date).toBe("2026-12-13");
    expect(view.days).toEqual([expect.objectContaining({ code: "A-01", state: "available", holderName: null })]);
  });

  it("系統管理員沒有自己的預約", async () => {
    await site("北廠");
    const access = await resolvePlatformAccess(rules, { kind: "system_admin", adminId: 1, username: "admin", expiresAt });
    if (access.kind !== "ok") throw new Error("setup failed");

    const view = await loadUserPlatform(rules, access.viewer, {}, now);

    expect(view.mine).toEqual([]);
  });

  it("本月的未充電違規：只有自己的，依使用日、有車（回報當時的廠區和車號）和回報時間，還有次數", async () => {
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
      violations: [{ id: expect.any(Number), usageDate: "2026-12-12", siteName: "北廠", liftCode: "3", reportedAt: now }],
      fineReceived: false,
      // 上個月只帶年月和有沒有收訖，不帶違規明細和次數
      lastMonth: { month: "2026-11", fineReceived: false },
    });
    expect(other.uncharged.violations.map((v) => v.liftCode)).toEqual(["5"]);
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
