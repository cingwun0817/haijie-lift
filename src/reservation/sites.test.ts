import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { activeLiftCount, checkSiteHasRoom, createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import { SITE_LIFT_LIMIT, type CommandContext, type Lift, type Site, type User } from "./types";
import { testSerialNumber } from "@/reservation/test-serial";

// 台灣時間 2026-12-13（日）早上 9 點
const now = new Date("2026-12-13T09:00:00+08:00");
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

async function lift(s: Site, code: string, name = `${code} 號車`): Promise<Lift> {
  const result = await rules.commands.createLift(admin, { siteId: s.id, serialNumber: testSerialNumber(), code, name, note: "" });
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

const as = (u: User, at: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, now: at });

describe("廠區管理", () => {
  it("新增的廠區是使用中，依名稱排序列出", async () => {
    await site("南廠");
    const result = await rules.commands.createSite(admin, { name: " 北廠 " });

    expect(result).toEqual({ ok: true, value: { id: expect.any(Number), name: "北廠", status: "active" }, notifications: [] });
    expect((await rules.queries.listSites()).map((s) => s.name)).toEqual(["北廠", "南廠"]);
  });

  it("名稱重複、空白或太長時拒絕新增", async () => {
    await site("北廠");

    expect(await rules.commands.createSite(admin, { name: "北廠" })).toEqual({
      ok: false,
      error: { code: "site_name_taken", message: "廠區「北廠」已經存在" },
    });
    expect(await rules.commands.createSite(admin, { name: "  " })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "廠區名稱不能空白" },
    });
    expect(await rules.commands.createSite(admin, { name: "廠".repeat(21) })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "廠區名稱最多 20 個字" },
    });
    expect(await rules.queries.listSites()).toHaveLength(1);
  });

  it("可以修改名稱；不能改成別的廠區的名稱，改成原本的名稱可以", async () => {
    const north = await site("北廠");
    await site("南廠");

    expect(await rules.commands.updateSite(admin, north.id, { name: "南廠" })).toEqual({
      ok: false,
      error: { code: "site_name_taken", message: "廠區「南廠」已經存在" },
    });
    expect((await rules.commands.updateSite(admin, north.id, { name: "北廠" })).ok).toBe(true);
    expect(await rules.commands.updateSite(admin, north.id, { name: "北廠二期" })).toEqual(
      expect.objectContaining({ ok: true, value: { ...north, name: "北廠二期" } }),
    );
    expect(await rules.commands.updateSite(admin, 999, { name: "東廠" })).toEqual({
      ok: false,
      error: { code: "site_not_found", message: "找不到這個廠區" },
    });
  });

  it.each([
    { title: "相同的名稱", name: "北廠" },
    { title: "只多了頭尾空白", name: " 北廠 " },
  ])("名稱沒有改變時儲存成功、回傳目前的資料，不寫操作紀錄：$title", async ({ name }) => {
    const north = await site("北廠");
    const logged = await rules.queries.listAuditLog();

    expect(await rules.commands.updateSite(admin, north.id, { name })).toEqual({ ok: true, value: north, notifications: [] });
    expect(await rules.queries.listAuditLog()).toEqual(logged);
  });

  it("沒有權限的人用相同的廠區名稱儲存，仍然被拒絕", async () => {
    const north = await site("北廠");
    const ming = await user("王小明");

    expect(await rules.commands.updateSite(as(ming), north.id, { name: "北廠" })).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有最高管理者可以維護廠區" },
    });
  });

  it("沒有未除役的自走車時可以停用，停用後可以再啟用", async () => {
    const north = await site("北廠");

    expect(await rules.commands.disableSite(admin, north.id)).toEqual(
      expect.objectContaining({ ok: true, value: { ...north, status: "disabled" } }),
    );
    expect(await rules.commands.disableSite(admin, north.id)).toEqual({
      ok: false,
      error: { code: "site_disabled", message: "廠區「北廠」已經停用" },
    });
    expect(await rules.commands.enableSite(admin, north.id)).toEqual(
      expect.objectContaining({ ok: true, value: { ...north, status: "active" } }),
    );
  });

  it("廠區還有未除役的自走車（可預約或維修中）時，停用被擋下並說明原因", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const b01 = await lift(north, "B-01");
    // 設定維修中的指令還沒有實作，直接把狀態寫進儲存
    await store.lifts.update(b01.id, { status: "maintenance" });

    expect(await rules.commands.disableSite(admin, north.id)).toEqual({
      ok: false,
      error: {
        code: "site_has_lifts",
        message: `廠區「北廠」還有 2 台未除役的自走車（${a01.serialNumber}、${b01.serialNumber}），請先除役或換到別的廠區`,
      },
    });
    expect((await rules.queries.findSite(north.id))?.status).toBe("active");
  });

  it("停用被擋下時，未除役的自走車依出廠序號自然排序列出（#277）", async () => {
    const north = await site("北廠");
    for (const serialNumber of ["20311", "19827", "2"]) {
      const created = await rules.commands.createLift(admin, { siteId: north.id, serialNumber, code: serialNumber, name: "自走車", note: "" });
      if (!created.ok) throw new Error(`setup failed: ${created.error.message}`);
    }

    expect(await rules.commands.disableSite(admin, north.id)).toEqual({
      ok: false,
      error: {
        code: "site_has_lifts",
        message: "廠區「北廠」還有 3 台未除役的自走車（2、19827、20311），請先除役或換到別的廠區",
      },
    });
  });

  it("廠區只剩已除役的自走車時可以停用", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    // 除役的指令還沒有實作，直接把狀態寫進儲存
    await store.lifts.update(a01.id, { status: "retired" });

    expect((await rules.commands.disableSite(admin, north.id)).ok).toBe(true);
  });

  it("自走車都換到別的廠區後，原本的廠區可以停用", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    const a01 = await lift(north, "A-01");
    await rules.commands.moveLift(admin, a01.id, { siteId: south.id });

    expect((await rules.commands.disableSite(admin, north.id)).ok).toBe(true);
  });

  it("只有管理者能維護廠區；使用者被拒絕", async () => {
    const north = await site("北廠");
    const ming = await user("王小明");
    const forbidden = { ok: false, error: { code: "forbidden", message: "只有最高管理者可以維護廠區" } };

    expect(await rules.commands.createSite(as(ming), { name: "南廠" })).toEqual(forbidden);
    expect(await rules.commands.updateSite(as(ming), north.id, { name: "南廠" })).toEqual(forbidden);
    expect(await rules.commands.disableSite(as(ming), north.id)).toEqual(forbidden);
    expect(await rules.commands.enableSite(as(ming), north.id)).toEqual(forbidden);
  });

  it("平台上只有最高管理者能維護廠區，管理者不行；管理者可以幫自走車換廠區", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    const a01 = await lift(north, "A-01");
    const promote = async (name: string, role: "manager" | "super_manager") => {
      const u = await user(name);
      const changed = await rules.commands.changeUserRole(admin, u.id, role);
      if (!changed.ok) throw new Error(changed.error.message);
      return { actor: { type: "user", userId: u.id }, channel: "platform", now } as const;
    };
    const manager = await promote("組長", "manager");
    const boss = await promote("老闆", "super_manager");

    expect(await rules.commands.createSite(manager, { name: "東廠" })).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有最高管理者可以維護廠區" },
    });
    expect((await rules.commands.disableSite(manager, south.id)).ok).toBe(false);
    expect((await rules.commands.createSite(boss, { name: "東廠" })).ok).toBe(true);
    expect((await rules.commands.disableSite(boss, south.id)).ok).toBe(true);
    expect((await rules.commands.enableSite(boss, south.id)).ok).toBe(true);
    expect((await rules.commands.moveLift(manager, a01.id, { siteId: south.id })).ok).toBe(true);
    expect((await rules.queries.listAuditLog())[0]).toMatchObject({
      action: "lift.moved",
      actorRole: "manager",
      channel: "platform",
    });
  });

  it("新增、修改、停用、啟用廠區都寫入操作紀錄；被拒絕時不寫", async () => {
    const north = await site("北廠");
    await rules.commands.createSite(admin, { name: "北廠" });
    await rules.commands.updateSite(admin, north.id, { name: "北廠二期" });
    await rules.commands.disableSite(admin, north.id);
    await rules.commands.enableSite(admin, north.id);

    const entries = (await rules.queries.listAuditLog()).reverse();
    const base = { actor: { type: "admin", adminId: 1 }, occurredAt: now, target: { type: "site", id: north.id } };
    expect(entries).toEqual([
      expect.objectContaining({ ...base, action: "site.created", summary: { name: "北廠" } }),
      expect.objectContaining({
        ...base,
        action: "site.updated",
        summary: { before: { name: "北廠" }, after: { name: "北廠二期" } },
      }),
      expect.objectContaining({ ...base, action: "site.disabled", summary: { name: "北廠二期" } }),
      expect.objectContaining({ ...base, action: "site.enabled", summary: { name: "北廠二期" } }),
    ]);
  });
});

describe("自走車的廠區", () => {
  it("不同廠區可以有相同的車號，同一廠區內不行", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    await lift(north, "A-01");

    expect((await rules.commands.createLift(admin, { siteId: south.id, serialNumber: testSerialNumber(), code: "A-01", name: "x", note: "" })).ok).toBe(true);
    expect(await rules.commands.createLift(admin, { siteId: north.id, serialNumber: testSerialNumber(), code: "A-01", name: "x", note: "" })).toEqual({
      ok: false,
      error: { code: "lift_code_taken", message: "北廠已經有車號「A-01」的自走車" },
    });
  });

  it("不能把自走車新增到不存在或已停用的廠區", async () => {
    const closed = await site("舊廠");
    await rules.commands.disableSite(admin, closed.id);

    expect(await rules.commands.createLift(admin, { siteId: 999, serialNumber: testSerialNumber(), code: "A-01", name: "x", note: "" })).toEqual({
      ok: false,
      error: { code: "site_not_found", message: "找不到這個廠區" },
    });
    expect(await rules.commands.createLift(admin, { siteId: closed.id, serialNumber: testSerialNumber(), code: "A-01", name: "x", note: "" })).toEqual({
      ok: false,
      error: { code: "site_disabled", message: "廠區「舊廠」已停用，不能放入自走車" },
    });
  });

  it("管理者可以幫自走車換廠區，寫入操作紀錄", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    const a01 = await lift(north, "A-01");

    const result = await rules.commands.moveLift(admin, a01.id, { siteId: south.id, code: "S-01" });

    expect(result).toEqual({ ok: true, value: { status: "moved", lift: { ...a01, siteId: south.id, code: "S-01" }, cancelled: [] }, notifications: [] });
    expect((await rules.queries.listAuditLog())[0]).toEqual(
      expect.objectContaining({
        actor: { type: "admin", adminId: 1 },
        occurredAt: now,
        action: "lift.moved",
        target: { type: "lift", id: a01.id },
        summary: {
          serialNumber: a01.serialNumber,
          before: { siteId: north.id, siteName: "北廠", code: "A-01" },
          after: { siteId: south.id, siteName: "南廠", code: "S-01" },
          cancelledReservationIds: [],
        },
      }),
    );
  });

  it("只有過去的預約或已取消的預約時，不用確認就換廠區", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    const a01 = await lift(north, "A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-13", endDate: "2026-12-13" });
    const later = await rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-20", endDate: "2026-12-20" });
    if (!later.ok) throw new Error("setup failed");
    await rules.commands.cancelReservation(as(hua), later.value.id);

    // 隔天：12/13 的預約已經是過去的
    const tomorrow: CommandContext = { ...admin, now: new Date("2026-12-14T08:00:00+08:00") };
    expect(await rules.commands.moveLift(tomorrow, a01.id, { siteId: south.id })).toMatchObject({ ok: true, value: { status: "moved" } });
  });

  it("新廠區已停用、不存在，或已經在那個廠區時，不能換廠區", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    const closed = await site("舊廠");
    await rules.commands.disableSite(admin, closed.id);
    const a01 = await lift(north, "A-01");

    expect(await rules.commands.moveLift(admin, a01.id, { siteId: closed.id })).toEqual({
      ok: false,
      error: { code: "site_disabled", message: "廠區「舊廠」已停用，不能放入自走車" },
    });
    expect(await rules.commands.moveLift(admin, a01.id, { siteId: north.id })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: `自走車 北廠 ${a01.serialNumber} 已經在北廠` },
    });
    expect(await rules.commands.moveLift(admin, a01.id, { siteId: 999 })).toEqual({
      ok: false,
      error: { code: "site_not_found", message: "找不到這個廠區" },
    });
    expect(await rules.commands.moveLift(admin, 999, { siteId: south.id })).toEqual({
      ok: false,
      error: { code: "lift_not_found", message: "找不到這台自走車" },
    });
  });

  it("使用者不能幫自走車換廠區", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    const a01 = await lift(north, "A-01");
    const ming = await user("王小明");

    expect(await rules.commands.moveLift(as(ming), a01.id, { siteId: south.id })).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有管理者可以執行這個動作" },
    });
  });
});

describe("每個廠區未除役的自走車最多 30 台", () => {
  const FULL_MESSAGE = "廠區「北廠」已經有 30 台未除役的自走車，每個廠區最多 30 台；請先把不用的車除役或換到別的廠區";

  /** 把廠區放滿 30 台，回傳放進去的車 */
  async function fill(s: Site): Promise<Lift[]> {
    const lifts: Lift[] = [];
    for (let i = 1; i <= SITE_LIFT_LIMIT; i++) lifts.push(await lift(s, `A-${String(i).padStart(2, "0")}`));
    return lifts;
  }

  it("上限是 30 台", () => {
    expect(SITE_LIFT_LIMIT).toBe(30);
  });

  it("規則：只數這個廠區未除役的車，未滿 30 台可以放，滿 30 台擋下並說明原因", () => {
    const north: Site = { id: 1, name: "北廠", status: "active" };
    const many = (n: number, siteId: number, status: Lift["status"]) => Array.from({ length: n }, () => ({ siteId, status }));
    const almost = [...many(20, 1, "available"), ...many(9, 1, "maintenance"), ...many(5, 1, "retired"), ...many(10, 2, "available")];

    expect(activeLiftCount(almost, 1)).toBe(29);
    expect(checkSiteHasRoom(north, almost)).toBeNull();
    expect(checkSiteHasRoom(north, [...almost, ...many(1, 1, "maintenance")])).toEqual({ code: "site_full", message: FULL_MESSAGE });
    expect(checkSiteHasRoom(north, [...almost, ...many(1, 1, "retired")])).toBeNull();
  });

  it("廠區已有 30 台未除役的車時，新增自走車被擋下並說明原因，也不寫入操作紀錄", async () => {
    const north = await site("北廠");
    await fill(north);
    const logged = (await rules.queries.listAuditLog()).length;

    expect(await rules.commands.createLift(admin, { siteId: north.id, serialNumber: testSerialNumber(), code: "A-31", name: "車", note: "" })).toEqual({
      ok: false,
      error: { code: "site_full", message: FULL_MESSAGE },
    });
    expect((await rules.queries.listLifts()).filter((l) => l.siteId === north.id)).toHaveLength(30);
    expect(await rules.queries.listAuditLog()).toHaveLength(logged);
  });

  it("維修中的車也計入；別的廠區不受影響", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    const lifts = await fill(north);
    await rules.commands.setLiftStatus(admin, lifts[0].id, "maintenance");

    const blocked = await rules.commands.createLift(admin, { siteId: north.id, serialNumber: testSerialNumber(), code: "A-31", name: "車", note: "" });
    expect(blocked.ok ? null : blocked.error.code).toBe("site_full");
    expect((await rules.commands.createLift(admin, { siteId: south.id, serialNumber: testSerialNumber(), code: "A-31", name: "車", note: "" })).ok).toBe(true);
  });

  it("已除役的車不計入：除役一台後可以再新增一台", async () => {
    const north = await site("北廠");
    const lifts = await fill(north);
    const retired = await rules.commands.setLiftStatus(admin, lifts[0].id, "retired");
    expect(retired.ok).toBe(true);

    expect((await rules.commands.createLift(admin, { siteId: north.id, serialNumber: testSerialNumber(), code: "A-31", name: "車", note: "" })).ok).toBe(true);
    const again = await rules.commands.createLift(admin, { siteId: north.id, serialNumber: testSerialNumber(), code: "A-32", name: "車", note: "" });
    expect(again).toEqual({ ok: false, error: { code: "site_full", message: FULL_MESSAGE } });
  });

  it("換廠區到已滿 30 台的廠區被擋下並說明原因，車留在原廠區，也不寫入操作紀錄", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    await fill(north);
    const b01 = await lift(south, "B-01");
    const logged = (await rules.queries.listAuditLog()).length;

    expect(await rules.commands.moveLift(admin, b01.id, { siteId: north.id })).toEqual({
      ok: false,
      error: { code: "site_full", message: FULL_MESSAGE },
    });
    expect(await rules.queries.findLift(b01.id)).toEqual(expect.objectContaining({ siteId: south.id }));
    expect(await rules.queries.listAuditLog()).toHaveLength(logged);
  });

  it("目標廠區有 29 台未除役的車（加上已除役的車）時，可以換進去成為第 30 台", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    const lifts = await fill(north);
    await rules.commands.setLiftStatus(admin, lifts[0].id, "retired");
    const b01 = await lift(south, "B-01");

    expect((await rules.commands.moveLift(admin, b01.id, { siteId: north.id })).ok).toBe(true);
    const active = (await rules.queries.listLifts()).filter((l) => l.siteId === north.id && l.status !== "retired");
    expect(active).toHaveLength(30);
  });
});

describe("預約記下預約當時的廠區", () => {
  it("預約和操作紀錄記下車子當時所在的廠區", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const ming = await user("王小明");

    const result = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    expect(result).toEqual(expect.objectContaining({ ok: true, value: expect.objectContaining({ siteId: north.id }) }));
    expect((await rules.queries.listAuditLog())[0].summary).toEqual(
      expect.objectContaining({ siteId: north.id, siteName: "北廠", liftCode: "A-01" }),
    );
  });

  it("車子換廠區後，舊的預約仍然屬於原本的廠區", async () => {
    const north = await site("北廠");
    const south = await site("南廠");
    const a01 = await lift(north, "A-01");
    const ming = await user("王小明");
    const reserved = await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-13", endDate: "2026-12-13" });
    if (!reserved.ok) throw new Error("setup failed");

    const tomorrow: CommandContext = { ...admin, now: new Date("2026-12-14T08:00:00+08:00") };
    expect((await rules.commands.moveLift(tomorrow, a01.id, { siteId: south.id, code: "S-01" })).ok).toBe(true);

    expect((await store.reservations.findById(reserved.value.id))?.siteId).toBe(north.id);
    // 換廠區後的新預約記下新的廠區
    const next = await rules.commands.reserve(as(ming, tomorrow.now), { liftId: a01.id, startDate: "2026-12-15", endDate: "2026-12-15" });
    expect(next).toEqual(expect.objectContaining({ ok: true, value: expect.objectContaining({ siteId: south.id }) }));
  });

  it("預約失敗的原因以「廠區＋出廠序號」稱呼自走車", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const ming = await user("王小明");
    const hua = await user("李小華");
    await rules.commands.reserve(as(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    expect(await rules.commands.reserve(as(hua), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" })).toEqual({
      ok: false,
      error: { code: "lift_taken", message: `自走車 北廠 ${a01.serialNumber} 在 12/14（一）已被王小明預約，請改選別台或換日期`, blockedDates: ["2026-12-14"] },
    });
  });
});

describe("車況依廠區分組", () => {
  async function setup() {
    const south = await site("南廠");
    const north = await site("北廠");
    // 出廠序號依新增順序遞增：同廠區的車況依出廠序號、車況表依車號，兩者順序相同
    const southA01 = await lift(south, "A-01");
    const southB01 = await lift(south, "B-01");
    const northA01 = await lift(north, "A-01");
    return { south, north, southA01, southB01, northA01 };
  }

  it("某一天的車況和車況表依廠區名稱排序，附上車子所在的廠區", async () => {
    const { north, south, southA01, southB01, northA01 } = await setup();

    const day = await rules.queries.dayStatus("2026-12-14");
    expect(day.map((d) => [d.site.id, d.lift.id])).toEqual([
      [north.id, northA01.id],
      [south.id, southA01.id],
      [south.id, southB01.id],
    ]);
    const board = await rules.queries.board(now);
    expect(board.rows.map((r) => [r.site.name, r.lift.code])).toEqual([
      ["北廠", "A-01"],
      ["南廠", "A-01"],
      ["南廠", "B-01"],
    ]);
  });

  it("同廠區依出廠序號自然排序（2 在 10 前面），不看車號；選車卡片的可預約車也一樣", async () => {
    const north = await site("北廠");
    const add = async (serialNumber: string, code: string) => {
      const result = await rules.commands.createLift(admin, { siteId: north.id, serialNumber, code, name: `${code} 號車`, note: "" });
      if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
      return result.value;
    };
    const s10 = await add("10", "A-01");
    const s2 = await add("2", "A-02");
    const s19827 = await add("19827", "A-03");
    const s1 = await add("1", "A-04");

    const expected = [s1.id, s2.id, s10.id, s19827.id];
    expect((await rules.queries.dayStatus("2026-12-14")).map((d) => d.lift.id)).toEqual(expected);
    expect((await rules.queries.availableLifts("2026-12-14")).map((l) => l.id)).toEqual(expected);
    expect((await rules.queries.availableLiftsForRange({ from: "2026-12-14", to: "2026-12-15" })).map((l) => l.lift.id)).toEqual(expected);
  });

  it("可以只看某個廠區", async () => {
    const { south, southA01, southB01 } = await setup();
    const ming = await user("王小明");
    await rules.commands.reserve(as(ming), { liftId: southA01.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    expect((await rules.queries.dayStatus("2026-12-14", { siteId: south.id })).map((d) => d.lift.id)).toEqual([
      southA01.id,
      southB01.id,
    ]);
    expect((await rules.queries.board(now, { siteId: south.id })).rows.map((r) => r.lift.id)).toEqual([
      southA01.id,
      southB01.id,
    ]);
    expect((await rules.queries.availableLifts("2026-12-14", { siteId: south.id })).map((l) => l.id)).toEqual([
      southB01.id,
    ]);
  });

  it("「我的預約」顯示預約當時的廠區", async () => {
    const { north, northA01 } = await setup();
    const ming = await user("王小明");
    await rules.commands.reserve(as(ming), { liftId: northA01.id, startDate: "2026-12-14", endDate: "2026-12-14" });

    expect(await rules.queries.myReservations(ming.id, now)).toEqual([
      expect.objectContaining({ lift: northA01, site: north, cancellable: true }),
    ]);
  });
});
