// 未充電回報（#116）：誰可以回報、違規記給誰（最近一個有效預約日，往回最多 14 天）、重複回報、
// 確認後資料變動、推播當事人本月第幾次，以及操作紀錄。撤銷違規（#119）：原因必填、不能復原、不算進次數、撤銷後可以重新成立。
// 同一台車一個回報日只能一筆、撤銷後可以重新回報（#233）。今天和前一個使用日是不同人時選擇記給誰（#234）。
// 罰款收訖（#120）：未達 3 次不能標記、不能重複標記、取消時原因必填、撤銷違規後標記保留、操作紀錄，以及不產生通知。
import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { canReportUncharged, createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, Lift, Reservation, Site, Trade, User } from "./types";
import { testSerialNumber } from "@/reservation/test-serial";

// 台灣時間 2026-12-21（一）早上 8 點
const now = new Date("2026-12-21T08:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

let store: Store;
let rules: ReservationRules;

beforeEach(() => {
  store = createMemoryStore();
  rules = createReservationRules(store);
});

async function site(name: string): Promise<Site> {
  const result = await rules.commands.createSite(admin, { name });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

/** code 給 null 時是進場檢查中（沒有車號）的車 */
async function lift(s: Site, code: string | null = "3"): Promise<Lift> {
  const result = await rules.commands.createLift(admin, { siteId: s.id, serialNumber: testSerialNumber(), code: code ?? undefined, name: `${code ?? "新"} 號車`, note: "" });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

async function user(name: string, trade: Trade = "partition", activate = true): Promise<User> {
  const result = await rules.commands.registerUser({ now }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  if (!activate) return result.value;
  const activated = await rules.commands.activateUser(admin, result.value.id);
  if (!activated.ok) throw new Error(`setup failed: ${activated.error.message}`);
  return activated.value;
}

async function withRole(u: User, role: "manager" | "super_manager"): Promise<User> {
  return (await store.users.update(u.id, { role }))!;
}

/** 管理者補登一段預約（可以是過去的日子） */
async function reserve(u: User, l: Lift, startDate: string, endDate = startDate): Promise<Reservation> {
  const result = await rules.commands.adminReserve(admin, { userId: u.id, liftId: l.id, startDate, endDate });
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

const chat = (u: User, at: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "chat", now: at });

/** 先看確認卡上的內容，再照確認卡送出；有兩個候選人時選第一個（今天的使用者） */
async function reportFromCard(reporter: User, l: Lift, at: Date = now) {
  const preview = await rules.queries.previewUncharged(chat(reporter, at), l.id);
  if (!preview.ok) throw new Error(`preview failed: ${preview.error.message}`);
  const [first] = preview.value.candidates;
  return rules.commands.reportUncharged(chat(reporter, at), { liftId: l.id, usageDate: first.usageDate, userId: first.user.id });
}

/** 確認卡上的候選人：[使用日, 名字, 是否已有人回報]；不能回報時是錯誤代碼 */
async function candidatesOf(reporter: User, l: Lift, at: Date = now) {
  const preview = await rules.queries.previewUncharged(chat(reporter, at), l.id);
  return preview.ok ? preview.value.candidates.map((c) => [c.usageDate, c.user.name, c.reported]) : preview.error.code;
}

describe("誰可以做未充電回報", () => {
  it("工種是工務的已啟用使用者，或角色是管理者、最高管理者的已啟用使用者可以；其他人不行", () => {
    const base = { status: "active", trade: "partition", role: "user" } as const;

    expect(canReportUncharged({ ...base, trade: "public_works" })).toBe(true);
    expect(canReportUncharged({ ...base, role: "manager" })).toBe(true);
    expect(canReportUncharged({ ...base, role: "super_manager", trade: null })).toBe(true);
    expect(canReportUncharged(base)).toBe(false);
    expect(canReportUncharged({ ...base, trade: null })).toBe(false);
    expect(canReportUncharged({ ...base, trade: "public_works", status: "pending" })).toBe(false);
    expect(canReportUncharged({ ...base, role: "manager", status: "disabled" })).toBe(false);
  });

  it("工種不是工務的一般使用者送出未充電回報：規則層拒絕，不記違規", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const hua = await user("李小華");
    await reserve(ming, l, "2026-12-20");

    const preview = await rules.queries.previewUncharged(chat(hua), l.id);
    const result = await rules.commands.reportUncharged(chat(hua), { liftId: l.id, usageDate: "2026-12-20", userId: ming.id });

    expect(preview).toEqual({ ok: false, error: { code: "forbidden", message: "只有工種是工務的人或管理者可以做未充電回報" } });
    expect(result).toEqual({ ok: false, error: { code: "forbidden", message: "只有工種是工務的人或管理者可以做未充電回報" } });
    expect(await store.unchargedViolations.list()).toEqual([]);
  });

  it("待啟用、已停用的工務人員：規則層拒絕", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    await reserve(ming, l, "2026-12-20");
    const pending = await user("待啟用工務", "public_works", false);
    const disabled = await user("停用工務", "public_works");
    await rules.commands.disableUser(admin, disabled.id);

    for (const u of [pending, disabled]) {
      const result = await rules.commands.reportUncharged(chat(u), { liftId: l.id, usageDate: "2026-12-20", userId: ming.id });
      expect(result.ok ? null : result.error.code).toBe("user_not_active");
      const preview = await rules.queries.previewUncharged(chat(u), l.id);
      expect(preview.ok ? null : preview.error.code).toBe("user_not_active");
    }
    expect(await store.unchargedViolations.list()).toEqual([]);
  });

  it("角色是管理者、最高管理者的人，工種不是工務也可以回報", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const b = await lift(north, "5");
    const ming = await user("王小明");
    await reserve(ming, a, "2026-12-20");
    await reserve(ming, b, "2026-12-20");
    const manager = await withRole(await user("陳經理"), "manager");
    const boss = await withRole(await user("林總"), "super_manager");

    expect((await reportFromCard(manager, a)).ok).toBe(true);
    expect((await reportFromCard(boss, b)).ok).toBe(true);
  });
});

describe("未充電回報成立", () => {
  it("記一筆違規給使用日的使用者，記下車、回報當時的廠區和車號、回報人和時間；推播當事人本月第幾次", async () => {
    const north = await site("北廠");
    const l = await lift(north, "3");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, l, "2026-12-18", "2026-12-19");

    const preview = await rules.queries.previewUncharged(chat(worker), l.id);
    expect(preview).toEqual({ ok: true, value: { lift: l, site: north, candidates: [{ usageDate: "2026-12-19", user: ming, reported: false }] } });

    const result = await rules.commands.reportUncharged(chat(worker), { liftId: l.id, usageDate: "2026-12-19", userId: ming.id });

    const violation = {
      id: expect.any(Number),
      liftId: l.id,
      siteId: north.id,
      liftCode: "3",
      usageDate: "2026-12-19",
      userId: ming.id,
      reporterId: worker.id,
      reportedAt: now,
      revokedAt: null,
      revokedBy: null,
      revokeReason: null,
    };
    expect(result).toEqual({
      ok: true,
      value: { violation, monthCount: 1 },
      notifications: [
        { userId: ming.id, kind: "uncharged.recorded", usageDate: "2026-12-19", lift: { id: l.id, serialNumber: l.serialNumber, name: "3 號車", siteName: "北廠" }, monthCount: 1 },
      ],
    });
    expect(await store.unchargedViolations.list()).toEqual([violation]);
  });

  it("違規次數算使用日所在的月份：11/30 使用的算進 11 月；同月的第二筆是本月第 2 次", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const b = await lift(north, "5");
    const c = await lift(north, "7");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, a, "2026-11-30");
    await reserve(ming, b, "2026-12-01");
    await reserve(ming, c, "2026-12-02");

    const nov = await reportFromCard(worker, a, new Date("2026-12-01T08:00:00+08:00"));
    const dec1 = await reportFromCard(worker, b, new Date("2026-12-02T08:00:00+08:00"));
    const dec2 = await reportFromCard(worker, c, new Date("2026-12-03T08:00:00+08:00"));

    expect([nov, dec1, dec2].map((r) => (r.ok ? [r.value.violation.usageDate, r.value.monthCount] : r.error.code))).toEqual([
      ["2026-11-30", 1],
      ["2026-12-01", 1],
      ["2026-12-02", 2],
    ]);
  });

  it("維修中的車也可以回報", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, l, "2026-12-20");
    await rules.commands.setLiftStatus(admin, l.id, "maintenance");

    const result = await reportFromCard(worker, l);

    expect(result.ok ? result.value.violation.usageDate : result.error.message).toBe("2026-12-20");
  });

  it("已除役的車和進場檢查中（沒有車號）的車不能回報", async () => {
    const north = await site("北廠");
    const retired = await lift(north, "3");
    const pending = await lift(north, null);
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, retired, "2026-12-20");
    await rules.commands.setLiftStatus(admin, retired.id, "retired");

    for (const l of [retired, pending]) {
      const preview = await rules.queries.previewUncharged(chat(worker), l.id);
      expect(preview).toEqual({ ok: false, error: { code: "lift_unavailable", message: "找不到這台自走車，或它已經除役" } });
      const result = await rules.commands.reportUncharged(chat(worker), { liftId: l.id, usageDate: "2026-12-20", userId: ming.id });
      expect(result.ok ? null : result.error.code).toBe("lift_unavailable");
    }
  });

  it("回報的人剛好就是那天的使用者：違規照樣成立", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const worker = await user("陳工務", "public_works");
    await reserve(worker, l, "2026-12-20");

    const result = await reportFromCard(worker, l);

    expect(result.ok ? [result.value.violation.userId, result.value.violation.reporterId] : result.error.code).toEqual([worker.id, worker.id]);
  });

  it("當事人已停用：違規照樣成立，但不推播給他", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, l, "2026-12-20");
    await rules.commands.disableUser(admin, ming.id);

    const result = await reportFromCard(worker, l);

    expect(result.ok ? [result.value.violation.userId, result.notifications] : result.error.code).toEqual([ming.id, []]);
  });

  it("寫進操作紀錄：回報人、角色、管道（聊天室）、時間，違規的車和使用者", async () => {
    const north = await site("北廠");
    const l = await lift(north, "3");
    const ming = await user("王小明");
    const worker = await withRole(await user("陳工務", "public_works"), "manager");
    await reserve(ming, l, "2026-12-20");

    const result = await reportFromCard(worker, l);
    if (!result.ok) throw new Error(result.error.message);

    const [entry] = await store.auditLog.list({ action: "uncharged.reported" });
    expect(entry).toEqual({
      id: expect.any(Number),
      occurredAt: now,
      actor: { type: "user", userId: worker.id },
      actorRole: "manager",
      channel: "chat",
      action: "uncharged.reported",
      target: { type: "uncharged_violation", id: result.value.violation.id },
      summary: {
        liftId: l.id,
        liftCode: "3",
        liftSerialNumber: l.serialNumber,
        siteId: north.id,
        siteName: "北廠",
        usageDate: "2026-12-20",
        userId: ming.id,
        userName: "王小明",
      },
    });
  });
});

describe("違規記給誰", () => {
  it("週一是甲、週二是乙用，週二早上回報：可以記給乙（回報日當天算）或甲", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const hua = await user("李小華");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, l, "2026-12-21");
    await reserve(hua, l, "2026-12-22");

    expect(await candidatesOf(worker, l, new Date("2026-12-22T08:00:00+08:00"))).toEqual([
      ["2026-12-22", "李小華", false],
      ["2026-12-21", "王小明", false],
    ]);
  });

  it("週末沒人用、週一早上回報：記給週五的使用者", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, l, "2026-12-18");

    expect(await candidatesOf(worker, l)).toEqual([["2026-12-18", "王小明", false]]);
  });

  it("最多往回找 14 天（含回報日）：第 14 天前的那一天還算，再早就回覆最近 14 天沒有使用紀錄", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const b = await lift(north, "5");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, a, "2026-12-08");
    await reserve(ming, b, "2026-12-07");

    const inWindow = await candidatesOf(worker, a);
    const tooOld = await rules.queries.previewUncharged(chat(worker), b.id);
    const report = await rules.commands.reportUncharged(chat(worker), { liftId: b.id, usageDate: "2026-12-07", userId: ming.id });

    expect(inWindow).toEqual([["2026-12-08", "王小明", false]]);
    expect(tooOld).toEqual({ ok: false, error: { code: "no_recent_usage", message: "最近 14 天沒有使用紀錄，無法記違規" } });
    expect(report.ok ? null : report.error.code).toBe("uncharged_changed");
  });

  it("被取消的預約日和提早結束之後的日子不算使用日", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const hua = await user("李小華");
    const worker = await user("陳工務", "public_works");
    // 王小明 12/15–12/17，12/17 被管理者取消；李小華 12/18–12/20，在 12/18 提早結束，12/19 起不算
    const r1 = await reserve(ming, l, "2026-12-15", "2026-12-17");
    await rules.commands.adminCancelReservation(admin, r1.id, { from: "2026-12-17", to: "2026-12-17" });
    const r2 = await reserve(hua, l, "2026-12-18", "2026-12-20");
    const ended = await rules.commands.endReservationEarly(chat(hua, new Date("2026-12-18T10:00:00+08:00")), r2.id);
    if (!ended.ok) throw new Error(ended.error.message);

    expect(await candidatesOf(worker, l)).toEqual([["2026-12-18", "李小華", false]]);

    await rules.commands.adminCancelReservation(admin, r2.id);
    expect(await candidatesOf(worker, l)).toEqual([["2026-12-16", "王小明", false]]);
  });
});

describe("重複回報與資料變動", () => {
  it("不是今天回報、但最近使用日已經有違規：確認卡和確認都回覆已有人回報，不重複記", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    const other = await user("張工務", "public_works");
    await reserve(ming, l, "2026-12-20");
    await reportFromCard(worker, l, new Date("2026-12-20T20:00:00+08:00"));

    const preview = await rules.queries.previewUncharged(chat(other), l.id);
    const result = await rules.commands.reportUncharged(chat(other), { liftId: l.id, usageDate: "2026-12-20", userId: ming.id });

    const already = { ok: false, error: { code: "uncharged_already_reported", message: "已有人回報" } };
    expect(preview).toEqual(already);
    expect(result).toEqual(already);
    expect(await store.unchargedViolations.list()).toHaveLength(1);
  });

  it("兩個人同時按下確認：只成立一筆，另一個回覆今天已經有人回報", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    const other = await user("張工務", "public_works");
    await reserve(ming, l, "2026-12-20");
    const input = { liftId: l.id, usageDate: "2026-12-20", userId: ming.id };

    const results = await Promise.all([rules.commands.reportUncharged(chat(worker), input), rules.commands.reportUncharged(chat(other), input)]);

    expect(results.map((r) => (r.ok ? "ok" : r.error.code)).sort()).toEqual(["ok", "uncharged_reported_today"]);
    expect(await store.unchargedViolations.list()).toHaveLength(1);
  });

  it("確認卡出現後預約被取消：按確認時回覆資料已變動，請重新回報，不成立違規", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const hua = await user("李小華");
    const worker = await user("陳工務", "public_works");
    const r = await reserve(ming, l, "2026-12-20");
    await reserve(hua, l, "2026-12-19");
    const preview = await rules.queries.previewUncharged(chat(worker), l.id);
    if (!preview.ok) throw new Error(preview.error.message);

    await rules.commands.adminCancelReservation(admin, r.id);
    const result = await rules.commands.reportUncharged(chat(worker), { liftId: l.id, usageDate: preview.value.candidates[0].usageDate, userId: preview.value.candidates[0].user.id });

    expect(result).toEqual({ ok: false, error: { code: "uncharged_changed", message: "資料已變動，請重新回報" } });
    expect(await store.unchargedViolations.list()).toEqual([]);
  });

  it("確認卡上的使用者和重新算出來的不同（例如改派）：回覆資料已變動", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const hua = await user("李小華");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, l, "2026-12-20");

    const result = await rules.commands.reportUncharged(chat(worker), { liftId: l.id, usageDate: "2026-12-20", userId: hua.id });

    expect(result.ok ? null : result.error.code).toBe("uncharged_changed");
  });
});

describe("同一台車一個回報日只能一筆", () => {
  const TODAY = { ok: false, error: { code: "uncharged_reported_today", message: "這台車今天已經有人回報未充電" } };
  let north: Site;
  let l: Lift;
  let ming: User;
  let hua: User;
  let worker: User;

  beforeEach(async () => {
    north = await site("北廠");
    l = await lift(north, "3");
    ming = await user("王小明");
    hua = await user("李小華");
    worker = await user("陳工務", "public_works");
  });

  /** 選車（確認卡）和直接送出確認都回覆今天已經有人回報，沒有多記一筆 */
  async function expectBlocked(target: { usageDate: string; userId: number }, at: Date = now) {
    const before = await store.unchargedViolations.list();
    expect(await rules.queries.previewUncharged(chat(worker, at), l.id)).toEqual(TODAY);
    expect(await rules.commands.reportUncharged(chat(worker, at), { liftId: l.id, ...target })).toEqual(TODAY);
    expect(await store.unchargedViolations.list()).toEqual(before);
  }

  it("記給今天的使用者後，他的預約被取消、使用日退回前一天的使用者：同一天再回報不成立", async () => {
    await reserve(hua, l, "2026-12-20");
    const today = await reserve(ming, l, "2026-12-21");
    expect((await reportFromCard(worker, l)).ok).toBe(true);

    const cancelled = await rules.commands.adminCancelReservation(admin, today.id);
    if (!cancelled.ok) throw new Error(cancelled.error.message);

    await expectBlocked({ usageDate: "2026-12-20", userId: hua.id });
  });

  it("記給今天的使用者後，他的預約被改派到別台、使用日退回前一天的使用者：同一天再回報不成立", async () => {
    const other = await lift(north, "5");
    await reserve(hua, l, "2026-12-20");
    const today = await reserve(ming, l, "2026-12-21");
    expect((await reportFromCard(worker, l)).ok).toBe(true);

    const moved = await rules.commands.reassignReservation(admin, today.id, other.id);
    if (!moved.ok) throw new Error(moved.error.message);

    await expectBlocked({ usageDate: "2026-12-20", userId: hua.id });
    // 改派過去的那台車今天沒有人回報過，不受影響
    expect((await rules.queries.previewUncharged(chat(worker), other.id)).ok).toBe(true);
  });

  it("記給今天的使用者後，他的預約被取消、14 天內沒有其他使用紀錄：也回覆今天已經有人回報", async () => {
    const today = await reserve(ming, l, "2026-12-21");
    expect((await reportFromCard(worker, l)).ok).toBe(true);

    await rules.commands.adminCancelReservation(admin, today.id);

    await expectBlocked({ usageDate: "2026-12-21", userId: ming.id });
  });

  it("早上記給前一個使用日的使用者後才有人預約今天：同一天再回報不成立，隔天可以", async () => {
    await reserve(hua, l, "2026-12-20");
    expect((await reportFromCard(worker, l)).ok).toBe(true);

    await reserve(ming, l, "2026-12-21");

    await expectBlocked({ usageDate: "2026-12-21", userId: ming.id }, new Date("2026-12-21T20:00:00+08:00"));
    const nextDay = await reportFromCard(worker, l, new Date("2026-12-22T08:00:00+08:00"));
    expect(nextDay.ok && [nextDay.value.violation.usageDate, nextDay.value.violation.userId]).toEqual(["2026-12-21", ming.id]);
  });

  it("回報日以台灣時間判斷：午夜前後算不同天，UTC 換日前後仍是同一天", async () => {
    await reserve(ming, l, "2026-12-21");
    const today = await reserve(hua, l, "2026-12-22");

    expect((await reportFromCard(worker, l, new Date("2026-12-21T23:59:59+08:00"))).ok).toBe(true);
    expect((await reportFromCard(worker, l, new Date("2026-12-22T00:00:00+08:00"))).ok).toBe(true);

    // 台灣 12/22 00:00 是 UTC 12/21、09:00 是 UTC 12/22，仍然是同一個回報日
    await expectBlocked({ usageDate: "2026-12-22", userId: hua.id }, new Date("2026-12-22T09:00:00+08:00"));
    await rules.commands.adminCancelReservation({ ...admin, now: new Date("2026-12-22T09:00:00+08:00") }, today.id);
    await expectBlocked({ usageDate: "2026-12-21", userId: ming.id }, new Date("2026-12-22T23:59:59+08:00"));
  });

  it("今天回報過的車換了車號或換了廠區：仍然是同一台車，同一天不能再回報", async () => {
    await reserve(hua, l, "2026-12-20");
    expect((await reportFromCard(worker, l)).ok).toBe(true);

    const renamed = await rules.commands.updateLift(admin, l.id, { name: l.name, note: "", code: "9" });
    if (!renamed.ok) throw new Error(renamed.error.message);
    // 換車號、換廠區後都有人預約今天，最近使用日和回報過的那天不同
    const today = await reserve(ming, l, "2026-12-21");
    await expectBlocked({ usageDate: "2026-12-21", userId: ming.id });

    await rules.commands.adminCancelReservation(admin, today.id);
    const south = await site("南廠");
    const moved = await rules.commands.moveLift(admin, l.id, { siteId: south.id, code: "1", confirmed: true });
    if (!moved.ok) throw new Error(moved.error.message);
    await reserve(ming, l, "2026-12-21");
    await expectBlocked({ usageDate: "2026-12-21", userId: ming.id });
    expect(await rules.queries.reportedUnchargedLiftIds(now)).toEqual([l.id]);
  });

  it("選車列表：今天回報過的車在最近使用日改變後仍標成已回報；隔天只看最近使用日；撤銷後移除", async () => {
    await reserve(hua, l, "2026-12-20");
    const result = await reportFromCard(worker, l);
    if (!result.ok) throw new Error(result.error.message);
    await reserve(ming, l, "2026-12-21");

    expect(await rules.queries.reportedUnchargedLiftIds(now)).toEqual([l.id]);
    expect(await rules.queries.reportedUnchargedLiftIds(new Date("2026-12-22T08:00:00+08:00"))).toEqual([]);

    await rules.commands.revokeUncharged(admin, result.value.violation.id, { reason: "記錯人" });
    expect(await rules.queries.reportedUnchargedLiftIds(now)).toEqual([]);
  });

  it("撤銷後同一天可以重新回報，次數不限，記給同一人或另一人都可以；違規次數不含已撤銷的", async () => {
    await reserve(hua, l, "2026-12-20");
    const today = await reserve(ming, l, "2026-12-21");
    const recorded: [number, number][] = [];
    const report = async () => {
      const result = await reportFromCard(worker, l);
      if (!result.ok) throw new Error(result.error.message);
      recorded.push([result.value.violation.userId, result.value.monthCount]);
      return result.value.violation.id;
    };

    for (let i = 0; i < 2; i++) {
      const revoked = await rules.commands.revokeUncharged(admin, await report(), { reason: "記錯人" });
      expect(revoked.ok && revoked.value.monthCount).toBe(0);
    }
    await rules.commands.adminCancelReservation(admin, today.id);
    await report();

    expect(recorded).toEqual([
      [ming.id, 1],
      [ming.id, 1],
      [hua.id, 1],
    ]);
    expect((await rules.queries.unchargedMonth("2026-12")).users.map((u) => [u.userId, u.count])).toEqual([[hua.id, 1]]);
    await expectBlocked({ usageDate: "2026-12-20", userId: hua.id });
  });
});

describe("選擇記給今天或前一個使用日的使用者", () => {
  const CHANGED = { ok: false, error: { code: "uncharged_changed", message: "資料已變動，請重新回報" } };
  let l: Lift;
  let ming: User;
  let hua: User;
  let worker: User;

  beforeEach(async () => {
    l = await lift(await site("北廠"), "3");
    ming = await user("王小明");
    hua = await user("李小華");
    worker = await user("陳工務", "public_works");
  });

  /** 照指定的使用日和使用者送出回報 */
  const report = (usageDate: string, u: User, at: Date = now, reporter = worker) =>
    rules.commands.reportUncharged(chat(reporter, at), { liftId: l.id, usageDate, userId: u.id });

  it("今天和前一個使用日是不同人：候選人依序是今天和前一個使用日的使用者，中間沒人用的日子跳過", async () => {
    await reserve(hua, l, "2026-12-18");
    await reserve(ming, l, "2026-12-21");

    expect(await candidatesOf(worker, l)).toEqual([
      ["2026-12-21", "王小明", false],
      ["2026-12-18", "李小華", false],
    ]);
  });

  it("兩個候選人選誰就記給誰：違規、推播和操作紀錄都是選的那一個", async () => {
    await reserve(hua, l, "2026-12-20");
    await reserve(ming, l, "2026-12-21");

    const toHua = await report("2026-12-20", hua);

    if (!toHua.ok) throw new Error(toHua.error.message);
    expect(toHua.value.violation).toMatchObject({ usageDate: "2026-12-20", userId: hua.id, reporterId: worker.id });
    expect(toHua.notifications).toEqual([expect.objectContaining({ userId: hua.id, kind: "uncharged.recorded", usageDate: "2026-12-20", monthCount: 1 })]);
    expect((await store.auditLog.list()).filter((e) => e.action === "uncharged.reported").map((e) => e.summary)).toEqual([
      expect.objectContaining({ usageDate: "2026-12-20", userId: hua.id, userName: "李小華" }),
    ]);

    await rules.commands.revokeUncharged(admin, toHua.value.violation.id, { reason: "記錯人" });
    const toMing = await report("2026-12-21", ming);
    expect(toMing.ok && toMing.value.violation).toMatchObject({ usageDate: "2026-12-21", userId: ming.id });
  });

  it("1/1 回報、選 12/31 的使用者：違規算在 12 月，次數接著 12 月的算", async () => {
    await violations(hua, worker, ["2026-12-10"]);
    await reserve(hua, l, "2026-12-31");
    await reserve(ming, l, "2027-01-01");

    const result = await report("2026-12-31", hua, new Date("2027-01-01T08:00:00+08:00"));

    expect(result.ok && result.value.monthCount).toBe(2);
    expect((await rules.queries.unchargedMonth("2026-12")).users.map((u) => [u.userId, u.count])).toEqual([[hua.id, 2]]);
    expect((await rules.queries.unchargedMonth("2027-01")).users).toEqual([]);
  });

  it("前一個使用日也是今天的使用者：只有他一個候選人，不再往更早找別人，更早的人送出也不成立", async () => {
    await reserve(hua, l, "2026-12-18");
    await reserve(ming, l, "2026-12-20", "2026-12-21");

    expect(await candidatesOf(worker, l)).toEqual([["2026-12-21", "王小明", false]]);
    expect(await report("2026-12-18", hua)).toEqual(CHANGED);
    expect(await report("2026-12-20", ming)).toEqual(CHANGED);
    expect(await store.unchargedViolations.list()).toEqual([]);
  });

  it("今天沒有人預約：只有最近一個使用日的使用者，再往前是別人也不列", async () => {
    await reserve(hua, l, "2026-12-19");
    await reserve(ming, l, "2026-12-20");

    expect(await candidatesOf(worker, l)).toEqual([["2026-12-20", "王小明", false]]);
    expect(await report("2026-12-19", hua)).toEqual(CHANGED);
  });

  it("前一個使用日最多往回找 14 天（含回報日）：第 14 天前的還列，再早就只有今天的使用者", async () => {
    await reserve(ming, l, "2026-12-21");
    await reserve(hua, l, "2026-12-07");
    expect(await candidatesOf(worker, l)).toEqual([["2026-12-21", "王小明", false]]);

    await reserve(hua, l, "2026-12-08");
    expect(await candidatesOf(worker, l)).toEqual([
      ["2026-12-21", "王小明", false],
      ["2026-12-08", "李小華", false],
    ]);
  });

  it("前一個使用日被取消、或提早結束釋出的日子不列為候選人", async () => {
    const zhang = await user("張三");
    await reserve(zhang, l, "2026-12-17");
    const early = await reserve(hua, l, "2026-12-18", "2026-12-19");
    const ended = await rules.commands.endReservationEarly(chat(hua, new Date("2026-12-18T10:00:00+08:00")), early.id);
    if (!ended.ok) throw new Error(ended.error.message);
    const cancelled = await reserve(zhang, l, "2026-12-20");
    await rules.commands.adminCancelReservation(admin, cancelled.id);
    await reserve(ming, l, "2026-12-21");

    expect(await candidatesOf(worker, l)).toEqual([
      ["2026-12-21", "王小明", false],
      ["2026-12-18", "李小華", false],
    ]);
    expect(await report("2026-12-20", zhang)).toEqual(CHANGED);
  });

  it("前一個使用日已有人回報：標示出來、選他被拒絕、選今天的使用者成立", async () => {
    await reserve(hua, l, "2026-12-20");
    expect((await report("2026-12-20", hua, new Date("2026-12-20T20:00:00+08:00"))).ok).toBe(true);
    await reserve(ming, l, "2026-12-21");

    expect(await candidatesOf(worker, l)).toEqual([
      ["2026-12-21", "王小明", false],
      ["2026-12-20", "李小華", true],
    ]);
    expect(await rules.queries.reportedUnchargedLiftIds(now)).toEqual([]);
    expect(await report("2026-12-20", hua)).toEqual({ ok: false, error: { code: "uncharged_already_reported", message: "已有人回報" } });
    expect((await report("2026-12-21", ming)).ok).toBe(true);
    expect(await rules.queries.reportedUnchargedLiftIds(now)).toEqual([l.id]);
  });

  it("送出的使用日和使用者要是同一個候選人：兩個人的日期和名字對調時回覆資料已變動", async () => {
    await reserve(hua, l, "2026-12-20");
    await reserve(ming, l, "2026-12-21");

    expect(await report("2026-12-21", hua)).toEqual(CHANGED);
    expect(await report("2026-12-20", ming)).toEqual(CHANGED);
    expect(await store.unchargedViolations.list()).toEqual([]);
  });

  it("兩個人同時回報同一台車、選不同的人：只成立一筆，另一個回覆今天已經有人回報", async () => {
    const other = await user("張工務", "public_works");
    await reserve(hua, l, "2026-12-20");
    await reserve(ming, l, "2026-12-21");

    const results = await Promise.all([report("2026-12-21", ming), report("2026-12-20", hua, now, other)]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: { code: "uncharged_reported_today", message: "這台車今天已經有人回報未充電" } }]);
    expect(await store.unchargedViolations.list()).toHaveLength(1);
  });
});

describe("選車列表上的已回報", () => {
  it("以最近使用日判斷：最近使用日已經有未撤銷的違規才算已回報", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const b = await lift(north, "5");
    const c = await lift(north, "7");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, a, "2026-12-19");
    await reserve(ming, b, "2026-12-18");
    await reserve(ming, c, "2026-12-20");
    await reportFromCard(worker, a, new Date("2026-12-19T20:00:00+08:00"));
    await reportFromCard(worker, b, new Date("2026-12-19T20:00:00+08:00"));
    // b 在違規之後又有人用：最近使用日變成 12/20，還沒有人回報
    await reserve(ming, b, "2026-12-20");

    expect(await rules.queries.reportedUnchargedLiftIds(now)).toEqual([a.id]);
  });
});

describe("確認時的上鎖順序", () => {
  it("按確認的交易先依廠區、自走車、使用者（由小到大）的順序上鎖，才檢查今天有沒有人回報、讀那台車的預約日", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, l, "2026-12-20");
    // 記下交易裡的上鎖和讀取預約日的順序
    const calls: string[] = [];
    const recorded: Store = {
      ...store,
      transaction: (fn) =>
        store.transaction((tx) =>
          fn({
            ...tx,
            sites: { ...tx.sites, lock: (id) => (calls.push(`site ${id}`), tx.sites.lock(id)) },
            lifts: { ...tx.lifts, lock: (id) => (calls.push(`lift ${id}`), tx.lifts.lock(id)) },
            users: { ...tx.users, lock: (id) => (calls.push(`user ${id}`), tx.users.lock(id)) },
            reservations: { ...tx.reservations, listActiveDays: (range) => (calls.push("days"), tx.reservations.listActiveDays(range)) },
            unchargedViolations: { ...tx.unchargedViolations, list: (f) => (calls.push("violations"), tx.unchargedViolations.list(f)) },
          }),
        ),
    };

    const result = await createReservationRules(recorded).commands.reportUncharged(chat(worker), { liftId: l.id, usageDate: "2026-12-20", userId: ming.id });

    expect(result.ok).toBe(true);
    const [first, second] = [ming.id, worker.id].sort((a, b) => a - b);
    expect(calls.slice(0, 6)).toEqual([`site ${north.id}`, `lift ${l.id}`, `user ${first}`, `user ${second}`, "violations", "days"]);
  });
});

/** 在不同的車上各記一筆違規給 u：每台車只在那一天被 u 預約，今天（12/21）由 reporter 回報 */
async function violations(u: User, reporter: User, dates: string[], s?: Site) {
  const at = s ?? (await site("違規廠"));
  const results = [];
  for (const [i, date] of dates.entries()) {
    const l = await lift(at, `${u.id}-${i + 1}`);
    await reserve(u, l, date);
    const result = await reportFromCard(reporter, l);
    if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
    results.push(result);
  }
  return results;
}

describe("某月的未充電違規列表與每人次數", () => {
  it("列出當月每一筆：使用日、車（回報當時的廠區和車號）、使用者、回報人、回報時間、狀態；依使用日排序", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const b = await lift(north, "5");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, a, "2026-12-18");
    await reserve(hua, b, "2026-12-15");
    const later = new Date("2026-12-21T09:30:00+08:00");
    await reportFromCard(worker, a, later);
    await reportFromCard(worker, b);

    const report = await rules.queries.unchargedMonth("2026-12");

    expect(report.month).toBe("2026-12");
    expect(
      report.violations.map((v) => [v.usageDate, v.siteName, v.liftCode, v.userName, v.reporterName, v.reportedAt, v.status]),
    ).toEqual([
      ["2026-12-15", "北廠", "5", "李小華", "陳工務", now, "active"],
      ["2026-12-18", "北廠", "3", "王小明", "陳工務", later, "active"],
    ]);
  });

  it("車子之後換了廠區或車號：列表照樣顯示回報當時的廠區和車號", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    const a = await lift(north, "3");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, a, "2026-12-18");
    await reportFromCard(worker, a);
    await store.lifts.update(a.id, { siteId: south.id, code: "9" });

    const [v] = (await rules.queries.unchargedMonth("2026-12")).violations;

    expect([v.siteName, v.liftCode]).toEqual(["北廠", "3"]);
  });

  it("最高管理者修正過出廠序號：舊的違規也顯示車子現在的出廠序號", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, a, "2026-12-18");
    await reportFromCard(worker, a);
    const fixed = await rules.commands.correctLiftSerialNumber(admin, a.id, "20311");
    if (!fixed.ok) throw new Error(fixed.error.message);

    const [v] = (await rules.queries.unchargedMonth("2026-12")).violations;

    expect(v.serialNumber).toBe("20311");
  });

  it("違規算在使用日所在的月份：11/30 使用、12/1 回報的算進 11 月，不在 12 月", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, a, "2026-11-30");
    await reportFromCard(worker, a, new Date("2026-12-01T08:00:00+08:00"));

    const nov = await rules.queries.unchargedMonth("2026-11");
    const dec = await rules.queries.unchargedMonth("2026-12");

    expect(nov.violations.map((v) => v.usageDate)).toEqual(["2026-11-30"]);
    expect(nov.users).toEqual([{ userId: ming.id, userName: "王小明", count: 1, reachedLimit: false, fine: null }]);
    expect(dec).toEqual({ month: "2026-12", violations: [], users: [] });
  });

  it("每人當月的違規次數：達 3 次以上的標出來；第 4 次以後照樣列出、照樣計數；依次數由多到少", async () => {
    const ming = await user("王小明");
    const hua = await user("李小華");
    const mei = await user("張小美");
    const worker = await user("陳工務", "public_works");
    const s = await site("北廠");
    await violations(hua, worker, ["2026-12-10"], s);
    await violations(ming, worker, ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"], s);
    await violations(mei, worker, ["2026-12-12", "2026-12-13", "2026-12-14"], s);

    const report = await rules.queries.unchargedMonth("2026-12");

    expect(report.violations).toHaveLength(8);
    expect(report.users).toEqual([
      { userId: ming.id, userName: "王小明", count: 4, reachedLimit: true, fine: null },
      { userId: mei.id, userName: "張小美", count: 3, reachedLimit: true, fine: null },
      { userId: hua.id, userName: "李小華", count: 1, reachedLimit: false, fine: null },
    ]);
  });

  it("月份格式不對時丟出錯誤", async () => {
    await expect(rules.queries.unchargedMonth("2026-13")).rejects.toThrow();
    await expect(rules.queries.unchargedMonth("2026/12")).rejects.toThrow();
  });
});

describe("當月違規達 3 次時不通知管理者", () => {
  it("第 3 次、第 4 次成立：只有給當事人的通知，不產生給管理者和最高管理者的", async () => {
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await withRole(await user("陳經理"), "manager");
    await withRole(await user("林總"), "super_manager");

    const results = await violations(ming, worker, ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);

    expect(results.map((r) => r.notifications)).toEqual(
      [1, 2, 3, 4].map((monthCount) => [expect.objectContaining({ userId: ming.id, kind: "uncharged.recorded", monthCount })]),
    );
  });

  it("當事人已停用：第 3 次成立時沒有任何通知", async () => {
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await withRole(await user("陳經理"), "manager");
    const s = await site("北廠");
    const lifts = [];
    for (const [i, date] of ["2026-12-10", "2026-12-11", "2026-12-12"].entries()) {
      const l = await lift(s, String(i + 1));
      await reserve(ming, l, date);
      lifts.push(l);
    }
    await reportFromCard(worker, lifts[0]);
    await reportFromCard(worker, lifts[1]);
    // 過去的預約日在停用時不會被取消
    await rules.commands.disableUser(admin, ming.id);
    const l = lifts[2];

    const third = await reportFromCard(worker, l);

    expect(third.ok && [third.value.monthCount, third.notifications]).toEqual([3, []]);
  });
});

describe("達 3 次未收訖的人數（後台選單）", () => {
  let north: Site;
  let ming: User;
  let worker: User;
  let liftNo = 0;

  beforeEach(async () => {
    north = await site("北廠");
    ming = await user("王小明");
    worker = await user("陳工務", "public_works");
  });

  /** 每個使用日各用一台車，當天晚上由陳工務回報成立一筆違規；回傳違規的 id */
  async function violate(u: User, ...dates: string[]): Promise<number[]> {
    const ids: number[] = [];
    for (const date of dates) {
      const l = await lift(north, `V${++liftNo}`);
      await reserve(u, l, date);
      const result = await reportFromCard(worker, l, new Date(`${date}T20:00:00+08:00`));
      if (!result.ok) throw new Error(result.error.message);
      ids.push(result.value.violation.id);
    }
    return ids;
  }

  /** [上個月人數, 本月人數] */
  async function people(at: Date = now): Promise<[number, number]> {
    const { lastMonth, thisMonth } = await rules.queries.outstandingFineCounts(at);
    return [lastMonth.people, thisMonth.people];
  }

  it("回傳上個月和本月的年月和人數：2 次不算，3 次算，第 4 次不重複算", async () => {
    await violate(ming, "2026-12-08", "2026-12-09");
    expect(await rules.queries.outstandingFineCounts(now)).toEqual({ lastMonth: { month: "2026-11", people: 0 }, thisMonth: { month: "2026-12", people: 0 } });

    await violate(ming, "2026-12-10");
    expect(await people()).toEqual([0, 1]);

    await violate(ming, "2026-12-11");
    expect(await people()).toEqual([0, 1]);
  });

  it("上個月和本月分開算：同一人兩個月都達 3 次時各算一次；兩個月合起來才 3 次的不算", async () => {
    const hua = await user("李小華");
    await violate(ming, "2026-11-10", "2026-11-11", "2026-11-12", "2026-12-01", "2026-12-02", "2026-12-03");
    await violate(hua, "2026-11-29", "2026-11-30", "2026-12-01");

    expect(await people()).toEqual([1, 1]);
  });

  it("兩個月以前的不算", async () => {
    await violate(ming, "2026-10-29", "2026-10-30", "2026-10-31");

    expect(await people()).toEqual([0, 0]);
    expect(await people(new Date("2026-11-30T12:00:00+08:00"))).toEqual([1, 0]);
  });

  it("標記收訖後減少，取消標記後加回；只影響標記的那個月", async () => {
    await violate(ming, "2026-11-10", "2026-11-11", "2026-11-12", "2026-12-01", "2026-12-02", "2026-12-03");

    const marked = await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-11" });
    if (!marked.ok) throw new Error(marked.error.message);
    expect(await people()).toEqual([0, 1]);

    await rules.commands.cancelFineReceived(admin, marked.value.id, { reason: "按錯了" });
    expect(await people()).toEqual([1, 1]);
  });

  it("撤銷到不足 3 次時減少", async () => {
    const [first, second] = await violate(ming, "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04");

    await rules.commands.revokeUncharged(admin, first, { reason: "記錯了" });
    expect(await people()).toEqual([0, 1]);

    await rules.commands.revokeUncharged(admin, second, { reason: "記錯了" });
    expect(await people()).toEqual([0, 0]);
  });

  it("標記收訖後同一個月又多一筆違規：不加回", async () => {
    await violate(ming, "2026-12-01", "2026-12-02", "2026-12-03");
    await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-12" });

    await violate(ming, "2026-12-04");

    expect(await people()).toEqual([0, 0]);
  });

  it("1 月時上個月是去年 12 月；月份以台灣時間為準，月底午夜前後不同", async () => {
    await violate(ming, "2026-12-29", "2026-12-30", "2026-12-31");

    // 台灣時間 12/31 23:59:59 和 1/1 00:00:00，UTC 都還是 12/31
    expect(await rules.queries.outstandingFineCounts(new Date("2026-12-31T15:59:59Z"))).toEqual({
      lastMonth: { month: "2026-11", people: 0 },
      thisMonth: { month: "2026-12", people: 1 },
    });
    expect(await rules.queries.outstandingFineCounts(new Date("2026-12-31T16:00:00Z"))).toEqual({
      lastMonth: { month: "2026-12", people: 1 },
      thisMonth: { month: "2027-01", people: 0 },
    });
  });

  it("已停用的人和管理者都算；和「未充電違規」頁標出已達 3 次而且還沒收訖的人數相同", async () => {
    const manager = await withRole(await user("陳經理"), "manager");
    const hua = await user("李小華");
    const mei = await user("張小美");
    await violate(ming, "2026-12-01", "2026-12-02", "2026-12-03");
    await violate(manager, "2026-12-01", "2026-12-02", "2026-12-03");
    await violate(hua, "2026-12-01", "2026-12-02", "2026-12-03");
    await violate(mei, "2026-12-01", "2026-12-02");
    await rules.commands.disableUser(admin, ming.id);
    await rules.commands.markFineReceived(admin, { userId: hua.id, month: "2026-12" });

    const report = await rules.queries.unchargedMonth("2026-12");

    expect(await people()).toEqual([0, 2]);
    expect(report.users.filter((u) => u.reachedLimit && u.fine === null).map((u) => u.userId).sort()).toEqual([ming.id, manager.id].sort());
  });

  it("只讀這兩個月的違規（一次）和收訖標記（各一次），不讀車、廠區和使用者", async () => {
    await violate(ming, "2026-11-10", "2026-11-11", "2026-11-12");
    const reads: unknown[] = [];
    const unreadable = new Proxy({}, { get: () => () => { throw new Error("不應該讀這份資料"); } });
    const limited: Store = {
      ...store,
      users: unreadable as Store["users"],
      lifts: unreadable as Store["lifts"],
      sites: unreadable as Store["sites"],
      unchargedViolations: { ...store.unchargedViolations, list: (f) => (reads.push(f), store.unchargedViolations.list(f)) },
      unchargedFines: { ...store.unchargedFines, list: (f) => (reads.push(f), store.unchargedFines.list(f)) },
    };

    const counts = await createReservationRules(limited).queries.outstandingFineCounts(now);

    expect(counts.lastMonth.people).toBe(1);
    expect(reads).toEqual([
      { from: "2026-11-01", to: "2026-12-31", revoked: false },
      { month: "2026-11", cancelled: false },
      { month: "2026-12", cancelled: false },
    ]);
  });
});

describe("某位使用者某月的未充電違規", () => {
  it("列出本人當月每一筆：使用日、車（回報當時的廠區和車號）、回報時間，依使用日排序；次數是筆數", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const b = await lift(north, "5");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, a, "2026-12-18");
    await reserve(ming, b, "2026-12-15");
    const later = new Date("2026-12-21T09:30:00+08:00");
    await reportFromCard(worker, a, later);
    await reportFromCard(worker, b);

    const mine = await rules.queries.userUnchargedMonth(ming.id, "2026-12");

    expect(mine.month).toBe("2026-12");
    expect(mine.count).toBe(2);
    expect(mine.violations.map((v) => [v.usageDate, v.siteName, v.liftCode, v.reportedAt])).toEqual([
      ["2026-12-15", "北廠", "5", now],
      ["2026-12-18", "北廠", "3", later],
    ]);
  });

  it("看不到別人的違規：別人當月的違規不列出、不算進次數", async () => {
    const s = await site("北廠");
    const ming = await user("王小明");
    const hua = await user("李小華");
    const worker = await user("陳工務", "public_works");
    await violations(hua, worker, ["2026-12-10", "2026-12-11"], s);
    await violations(ming, worker, ["2026-12-12"], s);

    const mine = await rules.queries.userUnchargedMonth(ming.id, "2026-12");
    const none = await rules.queries.userUnchargedMonth(worker.id, "2026-12");

    expect(mine.count).toBe(1);
    expect(mine.violations.map((v) => [v.userId, v.usageDate])).toEqual([[ming.id, "2026-12-12"]]);
    expect(none).toEqual({ month: "2026-12", count: 0, violations: [], fineReceived: false });
  });

  it("每一筆帶出車子現在的出廠序號：最高管理者修正序號後跟著變", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, a, "2026-12-12");
    await reportFromCard(worker, a);
    const corrected = await rules.commands.correctLiftSerialNumber(admin, a.id, "19827");
    if (!corrected.ok) throw new Error(corrected.error.message);

    const mine = await rules.queries.userUnchargedMonth(ming.id, "2026-12");

    expect(mine.violations.map((v) => [v.liftCode, v.serialNumber])).toEqual([["3", "19827"]]);
  });

  it("算在使用日所在的月份：11/30 使用、12/1 回報的只在 11 月", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, a, "2026-11-30");
    await reportFromCard(worker, a, new Date("2026-12-01T08:00:00+08:00"));

    const nov = await rules.queries.userUnchargedMonth(ming.id, "2026-11");
    const dec = await rules.queries.userUnchargedMonth(ming.id, "2026-12");

    expect(nov.violations.map((v) => v.usageDate)).toEqual(["2026-11-30"]);
    expect(nov.count).toBe(1);
    expect(dec).toEqual({ month: "2026-12", count: 0, violations: [], fineReceived: false });
  });

  it("月份格式不對時丟出錯誤", async () => {
    const ming = await user("王小明");
    await expect(rules.queries.userUnchargedMonth(ming.id, "2026-13")).rejects.toThrow();
  });
});

describe("撤銷未充電違規", () => {
  const platform = (u: User, at: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "platform", now: at });
  const later = new Date("2026-12-21T10:00:00+08:00");

  /** 北廠 3 號車 12/20 王小明用過，陳工務回報成立一筆違規 */
  async function recorded() {
    const north = await site("北廠");
    const l = await lift(north, "3");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, l, "2026-12-20");
    const result = await reportFromCard(worker, l);
    if (!result.ok) throw new Error(result.error.message);
    return { north, l, ming, worker, violation: result.value.violation };
  }

  it("撤銷後記下撤銷的人、時間和原因（去掉前後空白）", async () => {
    const { violation } = await recorded();

    const result = await rules.commands.revokeUncharged({ ...admin, now: later }, violation.id, { reason: "  記錯車了 " });

    const revoked = { ...violation, revokedAt: later, revokedBy: admin.actor, revokeReason: "記錯車了" };
    expect(result.ok && result.value).toEqual({ violation: revoked, monthCount: 0 });
    expect(await store.unchargedViolations.findById(violation.id)).toEqual(revoked);
  });

  it("原因必填：空白的原因被拒絕，違規沒有被撤銷", async () => {
    const { violation } = await recorded();

    for (const reason of ["", "   "]) {
      const result = await rules.commands.revokeUncharged(admin, violation.id, { reason });
      expect(result).toEqual({ ok: false, error: { code: "invalid_input", message: "請填寫撤銷的原因" } });
    }
    expect((await store.unchargedViolations.findById(violation.id))?.revokedAt).toBeNull();
  });

  it("管理者、最高管理者、系統管理員可以撤銷；一般使用者（就算是工務）不行", async () => {
    const north = await site("北廠");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    const manager = await withRole(await user("陳經理"), "manager");
    const boss = await withRole(await user("林總"), "super_manager");
    const ids: number[] = [];
    for (const code of ["3", "5", "7"]) {
      const l = await lift(north, code);
      await reserve(ming, l, "2026-12-20");
      const r = await reportFromCard(worker, l);
      if (!r.ok) throw new Error(r.error.message);
      ids.push(r.value.violation.id);
    }

    for (const u of [ming, worker]) {
      const result = await rules.commands.revokeUncharged(platform(u), ids[0], { reason: "記錯了" });
      expect(result.ok ? null : result.error.code).toBe("forbidden");
    }
    expect((await store.unchargedViolations.findById(ids[0]))?.revokedAt).toBeNull();

    expect((await rules.commands.revokeUncharged(platform(manager), ids[0], { reason: "記錯了" })).ok).toBe(true);
    expect((await rules.commands.revokeUncharged(platform(boss), ids[1], { reason: "記錯了" })).ok).toBe(true);
    expect((await rules.commands.revokeUncharged(admin, ids[2], { reason: "記錯了" })).ok).toBe(true);
  });

  it("管理者只能撤銷角色是使用者的人的違規；誰都不能撤銷自己的違規；最高管理者、系統管理員可以撤銷管理者的", async () => {
    const north = await site("北廠");
    const worker = await user("陳工務", "public_works");
    const manager = await withRole(await user("陳經理"), "manager");
    const other = await withRole(await user("張經理"), "manager");
    const boss = await withRole(await user("林總"), "super_manager");
    const ids = new Map<User, number>();
    for (const [i, u] of [manager, boss, other].entries()) {
      const l = await lift(north, String(i + 1));
      await reserve(u, l, "2026-12-20");
      const r = await reportFromCard(worker, l);
      if (!r.ok) throw new Error(r.error.message);
      ids.set(u, r.value.violation.id);
    }

    const own = await rules.commands.revokeUncharged(platform(manager), ids.get(manager)!, { reason: "記錯了" });
    const peer = await rules.commands.revokeUncharged(platform(manager), ids.get(other)!, { reason: "記錯了" });
    const bossOwn = await rules.commands.revokeUncharged(platform(boss), ids.get(boss)!, { reason: "記錯了" });

    expect(own).toEqual({ ok: false, error: { code: "forbidden", message: "不能撤銷自己的違規" } });
    expect(peer).toEqual({ ok: false, error: { code: "forbidden", message: "管理者只能處理角色為使用者的人，張經理是管理者" } });
    expect(bossOwn).toEqual({ ok: false, error: { code: "forbidden", message: "不能撤銷自己的違規" } });
    expect(await store.unchargedViolations.list({ revoked: true })).toEqual([]);
    expect((await rules.commands.revokeUncharged(platform(boss), ids.get(manager)!, { reason: "記錯了" })).ok).toBe(true);
    expect((await rules.commands.revokeUncharged(admin, ids.get(boss)!, { reason: "記錯了" })).ok).toBe(true);
  });

  it("撤銷不能復原：已撤銷的違規再撤銷一次被拒絕，原本的撤銷紀錄不變；找不到的違規也被拒絕", async () => {
    const { violation } = await recorded();
    await rules.commands.revokeUncharged(admin, violation.id, { reason: "記錯車了" });

    const again = await rules.commands.revokeUncharged({ ...admin, now: later }, violation.id, { reason: "再撤一次" });
    const missing = await rules.commands.revokeUncharged(admin, violation.id + 1000, { reason: "記錯了" });

    expect(again).toEqual({ ok: false, error: { code: "uncharged_already_revoked", message: "這筆違規已經撤銷過了，撤銷不能復原" } });
    expect(missing).toEqual({ ok: false, error: { code: "uncharged_not_found", message: "找不到這筆未充電違規" } });
    expect(await store.unchargedViolations.findById(violation.id)).toMatchObject({ revokedAt: now, revokeReason: "記錯車了" });
  });

  it("列表上顯示已撤銷、撤銷的人和原因；不算進違規次數", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const b = await lift(north, "5");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    const manager = await withRole(await user("陳經理"), "manager");
    await reserve(ming, a, "2026-12-18");
    await reserve(ming, b, "2026-12-19");
    const first = await reportFromCard(worker, a);
    await reportFromCard(worker, b);
    if (!first.ok) throw new Error(first.error.message);

    await rules.commands.revokeUncharged(platform(manager, later), first.value.violation.id, { reason: "記錯車了" });

    const report = await rules.queries.unchargedMonth("2026-12");
    expect(report.violations.map((v) => [v.usageDate, v.status, v.revokerName, v.revokeReason, v.revokedAt])).toEqual([
      ["2026-12-18", "revoked", "陳經理", "記錯車了", later],
      ["2026-12-19", "active", null, null, null],
    ]);
    expect(report.users).toEqual([{ userId: ming.id, userName: "王小明", count: 1, reachedLimit: false, fine: null }]);
    expect((await rules.queries.userUnchargedMonth(ming.id, "2026-12")).count).toBe(1);
  });

  it("系統管理員撤銷的，撤銷的人顯示「系統管理員」", async () => {
    const { violation } = await recorded();
    await rules.commands.revokeUncharged(admin, violation.id, { reason: "記錯車了" });

    expect((await rules.queries.unchargedMonth("2026-12")).violations.map((v) => v.revokerName)).toEqual(["系統管理員"]);
  });

  it("撤銷後，同一台車、同一個使用日可以重新回報並成立，選車列表上也不再標成已回報", async () => {
    const { l, ming, worker, violation } = await recorded();
    expect(await rules.queries.reportedUnchargedLiftIds(now)).toEqual([l.id]);

    await rules.commands.revokeUncharged(admin, violation.id, { reason: "記錯了" });

    expect(await rules.queries.reportedUnchargedLiftIds(now)).toEqual([]);
    const again = await reportFromCard(worker, l, later);
    expect(again.ok && again.value).toEqual({
      violation: expect.objectContaining({ liftId: l.id, usageDate: "2026-12-20", userId: ming.id, revokedAt: null }),
      monthCount: 1,
    });
    expect(await rules.queries.reportedUnchargedLiftIds(later)).toEqual([l.id]);
  });

  it("推播給當事人：使用日、車、撤銷原因和本月目前的違規次數", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const b = await lift(north, "5");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, a, "2026-12-19");
    await reserve(ming, b, "2026-12-20");
    const first = await reportFromCard(worker, a);
    await reportFromCard(worker, b);
    if (!first.ok) throw new Error(first.error.message);

    const result = await rules.commands.revokeUncharged(admin, first.value.violation.id, { reason: "那天有充電" });

    expect(result.ok && result.notifications).toEqual([
      {
        userId: ming.id,
        kind: "uncharged.revoked",
        usageDate: "2026-12-19",
        lift: { id: a.id, serialNumber: a.serialNumber, name: "3 號車", siteName: "北廠" },
        reason: "那天有充電",
        monthCount: 1,
      },
    ]);
  });

  it("當事人已停用：照樣撤銷，但不推播給他", async () => {
    const { ming, violation } = await recorded();
    await rules.commands.disableUser(admin, ming.id);

    const result = await rules.commands.revokeUncharged(admin, violation.id, { reason: "記錯了" });

    expect(result.ok && result.notifications).toEqual([]);
    expect((await store.unchargedViolations.findById(violation.id))?.revokeReason).toBe("記錯了");
  });

  it("當月的違規帶出當事人是否已停用，撤銷表單才知道會不會通知他", async () => {
    const { ming } = await recorded();
    const disabledFlags = async () => (await rules.queries.unchargedMonth("2026-12")).violations.map((v) => v.userDisabled);

    expect(await disabledFlags()).toEqual([false]);
    await rules.commands.disableUser(admin, ming.id);
    expect(await disabledFlags()).toEqual([true]);
  });

  it("寫進操作紀錄：撤銷的人、角色、管道（平台）、時間和原因", async () => {
    const { north, l, ming, violation } = await recorded();
    const boss = await withRole(await user("林總"), "super_manager");

    await rules.commands.revokeUncharged(platform(boss, later), violation.id, { reason: "記錯車了" });

    expect(await store.auditLog.list({ action: "uncharged.revoked" })).toEqual([
      {
        id: expect.any(Number),
        occurredAt: later,
        actor: { type: "user", userId: boss.id },
        actorRole: "super_manager",
        channel: "platform",
        action: "uncharged.revoked",
        target: { type: "uncharged_violation", id: violation.id },
        summary: {
          liftId: l.id,
          liftCode: "3",
          liftSerialNumber: l.serialNumber,
          siteId: north.id,
          siteName: "北廠",
          usageDate: "2026-12-20",
          userId: ming.id,
          userName: "王小明",
          reason: "記錯車了",
        },
      },
    ]);
  });

  it("撤銷的交易先鎖住當事人，才撤銷和計算次數（和同一個人的未充電回報輪流算次數）", async () => {
    const { ming, violation } = await recorded();
    const calls: string[] = [];
    const wrapped: Store = {
      ...store,
      transaction: (fn) =>
        store.transaction((tx) =>
          fn({
            ...tx,
            users: { ...tx.users, lock: (id) => (calls.push(`user ${id}`), tx.users.lock(id)) },
            unchargedViolations: {
              ...tx.unchargedViolations,
              revoke: (id, r) => (calls.push(`revoke ${id}`), tx.unchargedViolations.revoke(id, r)),
              list: (f) => (calls.push("count"), tx.unchargedViolations.list(f)),
            },
          }),
        ),
    };

    const result = await createReservationRules(wrapped).commands.revokeUncharged(admin, violation.id, { reason: "記錯了" });

    expect(result.ok).toBe(true);
    expect(calls).toEqual([`user ${ming.id}`, `revoke ${violation.id}`, "count"]);
  });

  it("被拒絕的撤銷（原因空白、已撤銷）不寫操作紀錄", async () => {
    const { violation } = await recorded();
    await rules.commands.revokeUncharged(admin, violation.id, { reason: " " });
    await rules.commands.revokeUncharged(admin, violation.id, { reason: "記錯了" });
    await rules.commands.revokeUncharged(admin, violation.id, { reason: "再撤一次" });

    expect(await store.auditLog.list({ action: "uncharged.revoked" })).toHaveLength(1);
  });
});

describe("罰款收訖", () => {
  const platform = (u: User, at: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "platform", now: at });
  const later = new Date("2026-12-21T10:00:00+08:00");

  /** 北廠 n 台車，ming 在 12/11 起每天用一台，陳工務每台各回報一次：ming 12 月有 n 次違規 */
  async function violations(n: number, who?: User) {
    const north = await site("北廠");
    const ming = who ?? (await user("王小明"));
    const worker = await user("陳工務", "public_works");
    const ids: number[] = [];
    for (let i = 1; i <= n; i++) {
      const l = await lift(north, String(i));
      await reserve(ming, l, `2026-12-${10 + i}`);
      const r = await reportFromCard(worker, l);
      if (!r.ok) throw new Error(r.error.message);
      ids.push(r.value.violation.id);
    }
    return { ming, worker, ids };
  }

  it("違規次數達 3 次：可以標記收訖，記下使用者、月份、備註（去掉前後空白）、標記的人和時間", async () => {
    const { ming } = await violations(3);

    const result = await rules.commands.markFineReceived({ ...admin, now: later }, { userId: ming.id, month: "2026-12", note: "  現金收訖 " });

    const expected = {
      id: expect.any(Number),
      userId: ming.id,
      month: "2026-12",
      note: "現金收訖",
      markedAt: later,
      markedBy: admin.actor,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
    };
    expect(result.ok && result.value).toEqual(expected);
    expect(await store.unchargedFines.list()).toEqual([expected]);
  });

  it("備註選填：沒有填時存成空字串", async () => {
    const { ming } = await violations(3);

    const result = await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-12" });

    expect(result.ok && result.value.note).toBe("");
  });

  it("未達 3 次不能標記：2 次、沒有違規、已撤銷的不算；不寫入、不推播", async () => {
    const { ming, ids } = await violations(3);
    const hua = await user("李小華");
    await rules.commands.revokeUncharged(admin, ids[0], { reason: "記錯了" });

    const two = await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-12" });
    const none = await rules.commands.markFineReceived(admin, { userId: hua.id, month: "2026-12" });
    const otherMonth = await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-11" });

    const error = { code: "fine_below_limit", message: "這個月的違規次數不到 3 次，不能標記罰款收訖" };
    expect(two).toEqual({ ok: false, error });
    expect(none).toEqual({ ok: false, error });
    expect(otherMonth).toEqual({ ok: false, error });
    expect(await store.unchargedFines.list()).toEqual([]);
    expect(await store.auditLog.list({ action: "uncharged.fine_received" })).toEqual([]);
  });

  it("不能重複標記：同一人同一月已經標記過時被拒絕，原本的標記不變；別的月份不受影響", async () => {
    const { ming } = await violations(3);
    const first = await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-12", note: "現金" });

    const again = await rules.commands.markFineReceived({ ...admin, now: later }, { userId: ming.id, month: "2026-12", note: "又按了一次" });

    expect(again).toEqual({ ok: false, error: { code: "fine_already_received", message: "王小明 2026 年 12 月的罰款已經標記收訖了" } });
    expect(await store.unchargedFines.list()).toEqual([first.ok && first.value]);
  });

  it("月份格式不對、找不到使用者時被拒絕", async () => {
    const { ming } = await violations(3);

    for (const month of ["2026-13", "2026/12", ""]) {
      const result = await rules.commands.markFineReceived(admin, { userId: ming.id, month });
      expect(result).toEqual({ ok: false, error: { code: "invalid_input", message: "月份格式不對" } });
    }
    const missing = await rules.commands.markFineReceived(admin, { userId: ming.id + 1000, month: "2026-12" });
    expect(missing.ok ? null : missing.error.code).toBe("user_not_found");
  });

  it("管理者、最高管理者、系統管理員可以標記；一般使用者（就算是工務）不行", async () => {
    const { ming, worker } = await violations(3);
    const manager = await withRole(await user("陳經理"), "manager");
    const boss = await withRole(await user("林總"), "super_manager");

    for (const u of [ming, worker]) {
      const result = await rules.commands.markFineReceived(platform(u), { userId: ming.id, month: "2026-12" });
      expect(result.ok ? null : result.error.code).toBe("forbidden");
    }
    expect(await store.unchargedFines.list()).toEqual([]);

    for (const ctx of [platform(manager), platform(boss), admin]) {
      const marked = await rules.commands.markFineReceived(ctx, { userId: ming.id, month: "2026-12" });
      expect(marked.ok).toBe(true);
      if (marked.ok) expect((await rules.commands.cancelFineReceived(ctx, marked.value.id, { reason: "按錯了" })).ok).toBe(true);
    }
  });

  it("管理者只能標記角色是使用者的人；誰都不能標記、取消自己的", async () => {
    const manager = await withRole(await user("陳經理"), "manager");
    const other = await withRole(await user("張經理"), "manager");
    await violations(3, other);
    const north = (await store.sites.list())[0];
    const worker = (await store.users.list()).find((u) => u.name === "陳工務")!;
    for (let i = 1; i <= 3; i++) {
      const l = await lift(north, `M${i}`);
      await reserve(manager, l, `2026-12-${14 + i}`);
      await reportFromCard(worker, l);
    }

    const own = await rules.commands.markFineReceived(platform(manager), { userId: manager.id, month: "2026-12" });
    const peer = await rules.commands.markFineReceived(platform(manager), { userId: other.id, month: "2026-12" });
    expect(own).toEqual({ ok: false, error: { code: "forbidden", message: "不能標記自己的罰款收訖" } });
    expect(peer).toEqual({ ok: false, error: { code: "forbidden", message: "管理者只能處理角色為使用者的人，張經理是管理者" } });

    const marked = await rules.commands.markFineReceived(admin, { userId: manager.id, month: "2026-12" });
    if (!marked.ok) throw new Error(marked.error.message);
    const cancelOwn = await rules.commands.cancelFineReceived(platform(manager), marked.value.id, { reason: "按錯了" });
    expect(cancelOwn).toEqual({ ok: false, error: { code: "forbidden", message: "不能取消自己的罰款收訖" } });
    expect((await store.unchargedFines.list({ cancelled: false })).map((f) => f.userId)).toEqual([manager.id]);
  });

  it("取消：原因必填（去掉前後空白）；記下取消的人、時間和原因；取消之後可以重新標記", async () => {
    const { ming } = await violations(3);
    const marked = await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-12" });
    if (!marked.ok) throw new Error(marked.error.message);

    for (const reason of ["", "   "]) {
      const result = await rules.commands.cancelFineReceived(admin, marked.value.id, { reason });
      expect(result).toEqual({ ok: false, error: { code: "invalid_input", message: "請填寫取消的原因" } });
    }
    expect((await store.unchargedFines.findById(marked.value.id))?.cancelledAt).toBeNull();

    const cancelled = await rules.commands.cancelFineReceived({ ...admin, now: later }, marked.value.id, { reason: " 按錯人了 " });
    expect(cancelled.ok && cancelled.value).toEqual({ ...marked.value, cancelledAt: later, cancelledBy: admin.actor, cancelReason: "按錯人了" });
    expect(cancelled.ok && cancelled.notifications).toEqual([]);

    const again = await rules.commands.markFineReceived({ ...admin, now: later }, { userId: ming.id, month: "2026-12", note: "重新標記" });
    expect(again.ok && again.value).toMatchObject({ userId: ming.id, month: "2026-12", note: "重新標記", cancelledAt: null });
  });

  it("已取消的標記再取消一次、找不到的標記：回覆沒有收訖標記可以取消", async () => {
    const { ming } = await violations(3);
    const marked = await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-12" });
    if (!marked.ok) throw new Error(marked.error.message);
    await rules.commands.cancelFineReceived(admin, marked.value.id, { reason: "按錯了" });

    const again = await rules.commands.cancelFineReceived({ ...admin, now: later }, marked.value.id, { reason: "再取消一次" });
    const missing = await rules.commands.cancelFineReceived(admin, marked.value.id + 1000, { reason: "按錯了" });

    const error = { code: "fine_not_found", message: "這筆罰款收訖已經取消了，或找不到" };
    expect(again).toEqual({ ok: false, error });
    expect(missing).toEqual({ ok: false, error });
    expect(await store.unchargedFines.findById(marked.value.id)).toMatchObject({ cancelledAt: now, cancelReason: "按錯了" });
  });

  it("每人次數上顯示收訖標記：標記的人、時間和備註；系統管理員標記的顯示「系統管理員」；取消的不顯示", async () => {
    const { ming } = await violations(3);
    const manager = await withRole(await user("陳經理"), "manager");
    const marked = await rules.commands.markFineReceived(platform(manager, later), { userId: ming.id, month: "2026-12", note: "現金" });
    if (!marked.ok) throw new Error(marked.error.message);

    expect((await rules.queries.unchargedMonth("2026-12")).users).toEqual([
      { userId: ming.id, userName: "王小明", count: 3, reachedLimit: true, fine: { id: marked.value.id, markedAt: later, markerName: "陳經理", note: "現金" } },
    ]);

    await rules.commands.cancelFineReceived(admin, marked.value.id, { reason: "按錯了" });
    expect((await rules.queries.unchargedMonth("2026-12")).users.map((u) => u.fine)).toEqual([null]);

    const byAdmin = await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-12" });
    expect((await rules.queries.unchargedMonth("2026-12")).users.map((u) => u.fine?.markerName)).toEqual(["系統管理員"]);
    expect(byAdmin.ok).toBe(true);
    expect((await rules.queries.unchargedMonth("2026-11")).users).toEqual([]);
  });

  it("撤銷違規後標記保留：次數不到 3 次時照樣列出標記，系統不自動取消；全部撤銷、次數 0 次時也照樣列出", async () => {
    const { ming, ids } = await violations(3);
    const marked = await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-12" });
    if (!marked.ok) throw new Error(marked.error.message);

    await rules.commands.revokeUncharged(admin, ids[0], { reason: "記錯了" });
    expect((await rules.queries.unchargedMonth("2026-12")).users).toEqual([
      { userId: ming.id, userName: "王小明", count: 2, reachedLimit: false, fine: expect.objectContaining({ id: marked.value.id }) },
    ]);

    await rules.commands.revokeUncharged(admin, ids[1], { reason: "記錯了" });
    await rules.commands.revokeUncharged(admin, ids[2], { reason: "記錯了" });
    expect((await rules.queries.unchargedMonth("2026-12")).users).toEqual([
      { userId: ming.id, userName: "王小明", count: 0, reachedLimit: false, fine: expect.objectContaining({ id: marked.value.id }) },
    ]);
    expect(await store.unchargedFines.findById(marked.value.id)).toMatchObject({ cancelledAt: null });
    expect((await rules.queries.userUnchargedMonth(ming.id, "2026-12")).fineReceived).toBe(true);
  });

  it("標記收訖成功時沒有任何通知，取消標記也沒有；當事人已停用時相同", async () => {
    const { ming } = await violations(3);

    const marked = await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-12" });
    if (!marked.ok) throw new Error(marked.error.message);
    expect(marked.notifications).toEqual([]);
    const cancelled = await rules.commands.cancelFineReceived(admin, marked.value.id, { reason: "按錯了" });
    expect(cancelled.ok && cancelled.notifications).toEqual([]);

    await rules.commands.disableUser(admin, ming.id);
    const disabled = await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-12" });
    expect(disabled.ok && disabled.notifications).toEqual([]);
  });

  it("標記和取消都寫進操作紀錄：操作的人、角色、管道、時間，對象是哪位使用者哪個月，以及備註和原因", async () => {
    const { ming } = await violations(3);
    const boss = await withRole(await user("林總"), "super_manager");

    const marked = await rules.commands.markFineReceived(platform(boss), { userId: ming.id, month: "2026-12", note: "現金" });
    if (!marked.ok) throw new Error(marked.error.message);
    await rules.commands.cancelFineReceived({ ...admin, now: later }, marked.value.id, { reason: "按錯了" });
    // 被拒絕的標記和取消不寫
    await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-11" });
    await rules.commands.cancelFineReceived(admin, marked.value.id, { reason: "再取消" });

    const target = { type: "uncharged_fine", id: marked.value.id };
    expect(await store.auditLog.list({ action: "uncharged.fine_received" })).toEqual([
      {
        id: expect.any(Number),
        occurredAt: now,
        actor: { type: "user", userId: boss.id },
        actorRole: "super_manager",
        channel: "platform",
        action: "uncharged.fine_received",
        target,
        summary: { userId: ming.id, userName: "王小明", month: "2026-12", monthCount: 3, note: "現金" },
      },
    ]);
    expect(await store.auditLog.list({ action: "uncharged.fine_cancelled" })).toEqual([
      {
        id: expect.any(Number),
        occurredAt: later,
        actor: admin.actor,
        actorRole: "system_admin",
        channel: "platform",
        action: "uncharged.fine_cancelled",
        target,
        summary: { userId: ming.id, userName: "王小明", month: "2026-12", note: "現金", reason: "按錯了" },
      },
    ]);
    expect((await store.auditLog.list({ userId: ming.id })).map((e) => e.action).slice(0, 2)).toEqual(["uncharged.fine_cancelled", "uncharged.fine_received"]);
  });

  it("標記的交易先鎖住當事人，才計算次數、寫入（和同一個人的未充電回報、撤銷輪流算次數）", async () => {
    const { ming } = await violations(3);
    const calls: string[] = [];
    const wrapped: Store = {
      ...store,
      transaction: (fn) =>
        store.transaction((tx) =>
          fn({
            ...tx,
            users: { ...tx.users, lock: (id) => (calls.push(`user ${id}`), tx.users.lock(id)) },
            unchargedViolations: { ...tx.unchargedViolations, list: (f) => (calls.push("count"), tx.unchargedViolations.list(f)) },
            unchargedFines: { ...tx.unchargedFines, insert: (f) => (calls.push("insert"), tx.unchargedFines.insert(f)) },
          }),
        ),
    };

    const result = await createReservationRules(wrapped).commands.markFineReceived(admin, { userId: ming.id, month: "2026-12" });

    expect(result.ok).toBe(true);
    expect(calls).toEqual([`user ${ming.id}`, "count", "insert"]);
  });

  it("使用者某月的違規帶著是否已標記收訖：標記後是 true，取消後是 false；別人的標記不算", async () => {
    const { ming } = await violations(3);
    const hua = await user("李小華");
    expect((await rules.queries.userUnchargedMonth(ming.id, "2026-12")).fineReceived).toBe(false);

    const marked = await rules.commands.markFineReceived(admin, { userId: ming.id, month: "2026-12" });
    if (!marked.ok) throw new Error(marked.error.message);
    expect((await rules.queries.userUnchargedMonth(ming.id, "2026-12")).fineReceived).toBe(true);
    expect((await rules.queries.userUnchargedMonth(ming.id, "2026-11")).fineReceived).toBe(false);
    expect((await rules.queries.userUnchargedMonth(hua.id, "2026-12")).fineReceived).toBe(false);

    await rules.commands.cancelFineReceived(admin, marked.value.id, { reason: "按錯了" });
    expect((await rules.queries.userUnchargedMonth(ming.id, "2026-12")).fineReceived).toBe(false);
  });
});
