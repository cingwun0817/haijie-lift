// 未充電回報（#116）：誰可以回報、違規記給誰（最近一個有效預約日，往回最多 14 天）、重複回報、
// 確認後資料變動、推播當事人本月第幾次，以及操作紀錄。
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

/** 先看確認卡上的內容，再照確認卡送出 */
async function reportFromCard(reporter: User, l: Lift, at: Date = now) {
  const preview = await rules.queries.previewUncharged(chat(reporter, at), l.id);
  if (!preview.ok) throw new Error(`preview failed: ${preview.error.message}`);
  return rules.commands.reportUncharged(chat(reporter, at), { liftId: l.id, usageDate: preview.value.usageDate, userId: preview.value.user.id });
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
    expect(preview).toEqual({ ok: true, value: { lift: l, site: north, usageDate: "2026-12-19", user: ming } });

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
        { userId: ming.id, kind: "uncharged.recorded", usageDate: "2026-12-19", lift: { id: l.id, code: "3", name: "3 號車", siteName: "北廠" }, monthCount: 1 },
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
  it("週一是甲、週二是乙用，週二早上回報：記給乙（回報日當天算）", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const hua = await user("李小華");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, l, "2026-12-21");
    await reserve(hua, l, "2026-12-22");

    const preview = await rules.queries.previewUncharged(chat(worker, new Date("2026-12-22T08:00:00+08:00")), l.id);

    expect(preview.ok ? [preview.value.usageDate, preview.value.user.name] : preview.error.code).toEqual(["2026-12-22", "李小華"]);
  });

  it("週末沒人用、週一早上回報：記給週五的使用者", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, l, "2026-12-18");

    const preview = await rules.queries.previewUncharged(chat(worker), l.id);

    expect(preview.ok ? [preview.value.usageDate, preview.value.user.name] : preview.error.code).toEqual(["2026-12-18", "王小明"]);
  });

  it("最多往回找 14 天（含回報日）：第 14 天前的那一天還算，再早就回覆最近 14 天沒有使用紀錄", async () => {
    const north = await site("北廠");
    const a = await lift(north, "3");
    const b = await lift(north, "5");
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    await reserve(ming, a, "2026-12-08");
    await reserve(ming, b, "2026-12-07");

    const inWindow = await rules.queries.previewUncharged(chat(worker), a.id);
    const tooOld = await rules.queries.previewUncharged(chat(worker), b.id);
    const report = await rules.commands.reportUncharged(chat(worker), { liftId: b.id, usageDate: "2026-12-07", userId: ming.id });

    expect(inWindow.ok ? inWindow.value.usageDate : inWindow.error.code).toBe("2026-12-08");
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

    const preview = await rules.queries.previewUncharged(chat(worker), l.id);

    expect(preview.ok ? [preview.value.usageDate, preview.value.user.name] : preview.error.code).toEqual(["2026-12-18", "李小華"]);

    await rules.commands.adminCancelReservation(admin, r2.id);
    const afterCancel = await rules.queries.previewUncharged(chat(worker), l.id);
    expect(afterCancel.ok ? [afterCancel.value.usageDate, afterCancel.value.user.name] : afterCancel.error.code).toEqual(["2026-12-16", "王小明"]);
  });
});

describe("重複回報與資料變動", () => {
  it("同一台車、同一個使用日已經有違規：確認卡和確認都回覆已有人回報，不重複記", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    const other = await user("張工務", "public_works");
    await reserve(ming, l, "2026-12-20");
    await reportFromCard(worker, l);

    const preview = await rules.queries.previewUncharged(chat(other), l.id);
    const result = await rules.commands.reportUncharged(chat(other), { liftId: l.id, usageDate: "2026-12-20", userId: ming.id });

    const already = { ok: false, error: { code: "uncharged_already_reported", message: "已有人回報" } };
    expect(preview).toEqual(already);
    expect(result).toEqual(already);
    expect(await store.unchargedViolations.list()).toHaveLength(1);
  });

  it("兩個人同時按下確認：只成立一筆，另一個回覆已有人回報", async () => {
    const north = await site("北廠");
    const l = await lift(north);
    const ming = await user("王小明");
    const worker = await user("陳工務", "public_works");
    const other = await user("張工務", "public_works");
    await reserve(ming, l, "2026-12-20");
    const input = { liftId: l.id, usageDate: "2026-12-20", userId: ming.id };

    const results = await Promise.all([rules.commands.reportUncharged(chat(worker), input), rules.commands.reportUncharged(chat(other), input)]);

    expect(results.map((r) => (r.ok ? "ok" : r.error.code)).sort()).toEqual(["ok", "uncharged_already_reported"]);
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
    const result = await rules.commands.reportUncharged(chat(worker), { liftId: l.id, usageDate: preview.value.usageDate, userId: preview.value.user.id });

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
  it("按確認的交易先依廠區、自走車、使用者（由小到大）的順序上鎖，才讀那台車的預約日", async () => {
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
          }),
        ),
    };

    const result = await createReservationRules(recorded).commands.reportUncharged(chat(worker), { liftId: l.id, usageDate: "2026-12-20", userId: ming.id });

    expect(result.ok).toBe(true);
    const [first, second] = [ming.id, worker.id].sort((a, b) => a - b);
    expect(calls).toEqual([`site ${north.id}`, `lift ${l.id}`, `user ${first}`, `user ${second}`, "days"]);
  });
});
