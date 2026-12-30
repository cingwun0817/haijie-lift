import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, Lift, Site, User } from "./types";

// 台灣時間 2026-12-15（二）下午 2 點
const now = new Date("2026-12-15T14:00:00+08:00");
const at = (s: string) => new Date(`${s}+08:00`);
const admin = (when: Date = now): CommandContext => ({ actor: { type: "admin", adminId: 1 }, now: when });
const chat = (u: User, when: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "chat", now: when });

let store: Store;
let rules: ReservationRules;

beforeEach(() => {
  store = createMemoryStore();
  rules = createReservationRules(store);
});

function ok<T>(result: { ok: true; value: T } | { ok: false; error: { message: string } }): T {
  if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
  return result.value;
}

async function site(name: string, when?: Date): Promise<Site> {
  return ok(await rules.commands.createSite(admin(when), { name }));
}

async function lift(s: Site, code: string, when?: Date): Promise<Lift> {
  return ok(await rules.commands.createLift(admin(when), { siteId: s.id, serialNumber: `SN-${code}`, code, name: `${code} 號車`, note: "" }));
}

async function user(name: string, when: Date = now): Promise<User> {
  const u = ok(await rules.commands.registerUser({ now: when }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" }));
  return ok(await rules.commands.activateUser(admin(when), u.id));
}

const labels = (rows: { actionLabel: string; targetLabel: string }[]) => rows.map((r) => `${r.actionLabel}｜${r.targetLabel}`);

describe("自走車詳細頁的時間軸", () => {
  it("由新到舊列出這台車的預約、取消、改派進與出、維修中、除役、換廠區、報修與處理報修；不含別台車的紀錄", async () => {
    const north = await site("北廠", at("2026-12-01T08:00:00"));
    const south = await site("南廠", at("2026-12-01T08:00:01"));
    const a01 = await lift(north, "A-01", at("2026-12-01T09:00:00"));
    const a02 = await lift(north, "A-02", at("2026-12-01T09:00:01"));
    const ming = await user("王小明", at("2026-12-01T10:00:00"));
    const hua = await user("李小華", at("2026-12-01T10:00:01"));

    const r1 = ok(await rules.commands.reserve(chat(ming, at("2026-12-02T08:00:00")), { liftId: a01.id, startDate: "2026-12-03" , endDate: "2026-12-03" }));
    ok(await rules.commands.cancelReservation(chat(ming, at("2026-12-02T09:00:00")), r1.id));
    // 改派出去：A-01 → A-02
    const r2 = ok(await rules.commands.reserve(chat(ming, at("2026-12-03T08:00:00")), { liftId: a01.id, startDate: "2026-12-10" , endDate: "2026-12-10" }));
    ok(await rules.commands.reassignReservation(admin(at("2026-12-03T09:00:00")), r2.id, a02.id));
    // 改派進來：A-02 → A-01
    const r3 = ok(await rules.commands.reserve(chat(hua, at("2026-12-04T08:00:00")), { liftId: a02.id, startDate: "2026-12-11" , endDate: "2026-12-11" }));
    ok(await rules.commands.reassignReservation(admin(at("2026-12-04T09:00:00")), r3.id, a01.id));
    const repair = ok(await rules.commands.reportRepair(chat(ming, at("2026-12-05T08:00:00")), { liftId: a01.id, description: "異音" }));
    ok(await rules.commands.resolveRepair(admin(at("2026-12-05T09:00:00")), repair.id, { resolution: "已上油" }));
    ok(await rules.commands.setLiftStatus(admin(at("2026-12-06T08:00:00")), a01.id, "maintenance"));
    ok(await rules.commands.setLiftStatus(admin(at("2026-12-06T09:00:00")), a01.id, "available"));
    ok(await rules.commands.moveLift(admin(at("2026-12-07T08:00:00")), a01.id, { siteId: south.id, code: "S-01" }));
    ok(await rules.commands.setLiftStatus(admin(at("2026-12-08T08:00:00")), a01.id, "retired"));
    // 別台車的紀錄不出現
    ok(await rules.commands.reportRepair(chat(ming, at("2026-12-09T08:00:00")), { liftId: a02.id, description: "異音" }));

    const timeline = await rules.queries.liftTimeline(a01.id, { now });

    expect(labels(timeline.rows)).toEqual([
      // 自走車的紀錄以當時的廠區＋車子現在的出廠序號稱呼：換廠區以前是北廠，之後是南廠；出廠序號不因換廠區、換車號改變
      "除役｜自走車 南廠 SN-A-01",
      "換廠區｜自走車 南廠 SN-A-01",
      "解除維修中｜自走車 北廠 SN-A-01",
      "設定維修中｜自走車 北廠 SN-A-01",
      "取消預約｜預約 2026-12-11 北廠 SN-A-01（李小華）",
      "處理報修｜報修 北廠 SN-A-01",
      "報修｜報修 北廠 SN-A-01",
      "改派預約｜預約 2026-12-11 北廠 SN-A-01（李小華）",
      "改派預約｜預約 2026-12-10 北廠 SN-A-02（王小明）",
      "預約｜預約 2026-12-10 北廠 SN-A-01（王小明）",
      "取消預約｜預約 2026-12-03 北廠 SN-A-01（王小明）",
      "預約｜預約 2026-12-03 北廠 SN-A-01（王小明）",
      "新增自走車｜自走車 北廠 SN-A-01",
    ]);
    expect(timeline.earlier).toBeNull();
  });

  it("一段預約的預約、取消、提早結束、改派進與出都顯示日期範圍；只處理其中幾天時寫明是哪幾天", async () => {
    const north = await site("北廠", at("2026-12-01T08:00:00"));
    const south = await site("南廠", at("2026-12-01T08:00:01"));
    const a03 = await lift(north, "3", at("2026-12-01T09:00:00"));
    const b05 = await lift(south, "5", at("2026-12-01T09:00:01"));
    const ming = await user("王小明", at("2026-12-01T10:00:00"));
    const hua = await user("李小華", at("2026-12-01T10:00:01"));
    // 李小華 12/13 – 12/17 在 3 號車上，12/15 提早結束
    const h = ok(await rules.commands.reserve(chat(hua, at("2026-12-12T08:00:00")), { liftId: a03.id, startDate: "2026-12-13", endDate: "2026-12-17" }));
    ok(await rules.commands.endReservationEarly(chat(hua, at("2026-12-15T08:00:00")), h.id));
    // 王小明 12/20 – 12/25 在 3 號車上：12/22 – 12/23 改派到南廠 5 號車，再取消 12/25
    const r = ok(await rules.commands.reserve(chat(ming, at("2026-12-15T09:00:00")), { liftId: a03.id, startDate: "2026-12-20", endDate: "2026-12-25" }));
    const moved = ok(await rules.commands.reassignReservation(admin(at("2026-12-15T10:00:00")), r.id, b05.id, { from: "2026-12-22", to: "2026-12-23" }));
    ok(await rules.commands.adminCancelReservation(admin(at("2026-12-15T11:00:00")), moved.split!.id, { from: "2026-12-25", to: "2026-12-25" }));

    const rows = (await rules.queries.liftTimeline(a03.id, { now })).rows.filter((row) => row.entry.target.type === "reservation");
    const into = (await rules.queries.liftTimeline(b05.id, { now })).rows.filter((row) => row.entry.target.type === "reservation");

    expect(rows.map((row) => `${row.actionLabel}｜${row.targetLabel}｜${row.detail}`)).toEqual([
      "取消預約｜預約 2026-12-24 – 2026-12-25 北廠 SN-3（王小明）｜取消 2026-12-25",
      `改派預約｜預約 2026-12-20 – 2026-12-25 南廠 SN-5（王小明）｜改派 2026-12-22 – 2026-12-23：北廠 SN-3 → 南廠 SN-5；拆出預約 #${moved.reassigned.id}、#${moved.split!.id}`,
      "預約｜預約 2026-12-20 – 2026-12-25 北廠 SN-3（王小明）｜",
      "提早結束｜預約 2026-12-13 – 2026-12-17 北廠 SN-3（李小華）｜提早結束：2026-12-16 起釋出",
      "預約｜預約 2026-12-13 – 2026-12-17 北廠 SN-3（李小華）｜",
    ]);
    expect(into.map((row) => `${row.actionLabel}｜${row.detail}`)).toEqual([
      `改派預約｜改派 2026-12-22 – 2026-12-23：北廠 SN-3 → 南廠 SN-5；拆出預約 #${moved.reassigned.id}、#${moved.split!.id}`,
    ]);
  });

  it("預設只列出近 3 個月（台灣時間的日期，含當天）；更早的紀錄由「看更早」往前載入，直到沒有更早的紀錄", async () => {
    const north = await site("北廠", at("2025-01-01T08:00:00"));
    const a01 = await lift(north, "A-01", at("2025-01-01T09:00:00"));
    // 很久以前的維修，中間隔了半年沒有紀錄
    ok(await rules.commands.setLiftStatus(admin(at("2026-03-10T08:00:00")), a01.id, "maintenance"));
    ok(await rules.commands.setLiftStatus(admin(at("2026-09-14T23:59:59")), a01.id, "available"));
    ok(await rules.commands.setLiftStatus(admin(at("2026-09-15T00:00:00")), a01.id, "maintenance"));

    const first = await rules.queries.liftTimeline(a01.id, { now });
    expect(first.since).toBe("2026-09-15");
    expect(labels(first.rows)).toEqual(["設定維修中｜自走車 北廠 SN-A-01"]);
    // 再往前 3 個月
    expect(first.earlier).toBe("2026-06-15");

    const second = await rules.queries.liftTimeline(a01.id, { now, since: first.earlier! });
    expect(labels(second.rows)).toEqual(["設定維修中｜自走車 北廠 SN-A-01", "解除維修中｜自走車 北廠 SN-A-01"]);
    // 往前 3 個月沒有紀錄時，直接往前到下一筆紀錄的那一天，每按一次都看得到更早的紀錄
    expect(second.earlier).toBe("2026-03-10");

    const third = await rules.queries.liftTimeline(a01.id, { now, since: second.earlier! });
    expect(labels(third.rows)).toHaveLength(3);
    expect(third.earlier).toBe("2025-01-01");

    const last = await rules.queries.liftTimeline(a01.id, { now, since: third.earlier! });
    expect(labels(last.rows)).toHaveLength(4);
    expect(last.earlier).toBeNull();
  });

  it("since 格式不對或在今天之後時，當作預設的近 3 個月", async () => {
    const north = await site("北廠", at("2026-01-01T08:00:00"));
    const a01 = await lift(north, "A-01", at("2026-01-01T09:00:00"));

    for (const since of ["abc", "2026-13-01", "2026-12-16"]) {
      const timeline = await rules.queries.liftTimeline(a01.id, { now, since });
      expect(timeline.since).toBe("2026-09-15");
      expect(timeline.rows).toHaveLength(0);
      expect(timeline.earlier).toBe("2026-01-01");
    }
  });
});
