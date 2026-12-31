import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, Role } from "./types";
import { testSerialNumber } from "@/reservation/test-serial";

const admin: CommandContext = {
  actor: { type: "admin", adminId: 1 },
  now: new Date("2026-12-13T09:00:00+08:00"),
};

let rules: ReservationRules;
let store: Store;
let siteId: number;

beforeEach(async () => {
  store = createMemoryStore();
  // 直接放進儲存，不經過規則模組，操作紀錄裡只有測試本身的動作
  siteId = (await store.sites.insert({ name: "北廠", status: "active" })).id;
  rules = createReservationRules(store);
});

describe("自走車管理", () => {
  it("管理者新增的自走車會出現在列表中，狀態為可預約", async () => {
    const result = await rules.commands.createLift(admin, {
      siteId,
      serialNumber: "SN-0001",
      code: "A-01",
      name: "一號車",
      note: "停在 B1",
    });

    expect(result.ok).toBe(true);
    expect(await rules.queries.listLifts()).toEqual([
      expect.objectContaining({ siteId, serialNumber: "SN-0001", code: "A-01", name: "一號車", note: "停在 B1", status: "available" }),
    ]);
  });

  it("同一廠區內車號重複時拒絕新增，並說明原因", async () => {
    await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });

    const result = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "另一台", note: "" });

    expect(result).toEqual({
      ok: false,
      error: { code: "lift_code_taken", message: "北廠已經有車號「A-01」的自走車" },
    });
    expect(await rules.queries.listLifts()).toHaveLength(1);
  });

  it("新增自走車會寫入操作紀錄：誰、何時、哪台、什麼動作", async () => {
    const result = await rules.commands.createLift(admin, { siteId, serialNumber: "SN-0001", code: "A-01", name: "一號車", note: "" });
    if (!result.ok) throw new Error("setup failed");

    expect(await rules.queries.listAuditLog()).toEqual([
      expect.objectContaining({
        actor: { type: "admin", adminId: 1 },
        occurredAt: new Date("2026-12-13T09:00:00+08:00"),
        target: { type: "lift", id: result.value.id },
        action: "lift.created",
        summary: { siteId, siteName: "北廠", serialNumber: "SN-0001", code: "A-01", name: "一號車", note: "" },
      }),
    ]);
  });

  it("車號重複而被拒絕時，不寫入操作紀錄", async () => {
    await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
    await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "另一台", note: "" });

    expect(await rules.queries.listAuditLog()).toHaveLength(1);
  });

  it("管理者可以修改自走車的名稱和備註，車號不變", async () => {
    const created = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
    if (!created.ok) throw new Error("setup failed");

    const result = await rules.commands.updateLift(admin, created.value.id, {
      name: "一號車（新）",
      note: "換過電池",
    });

    expect(result.ok).toBe(true);
    expect(await rules.queries.listLifts()).toEqual([
      expect.objectContaining({ code: "A-01", name: "一號車（新）", note: "換過電池" }),
    ]);
  });

  it("修改自走車會寫入操作紀錄，摘要包含變更前後", async () => {
    const created = await rules.commands.createLift(admin, { siteId, serialNumber: "SN-0001", code: "A-01", name: "一號車", note: "" });
    if (!created.ok) throw new Error("setup failed");
    const later: CommandContext = { ...admin, now: new Date("2026-12-14T10:30:00+08:00") };

    await rules.commands.updateLift(later, created.value.id, { name: "一號車", note: "換過電池" });

    const [latest] = await rules.queries.listAuditLog();
    expect(latest).toEqual(
      expect.objectContaining({
        actor: { type: "admin", adminId: 1 },
        occurredAt: new Date("2026-12-14T10:30:00+08:00"),
        target: { type: "lift", id: created.value.id },
        action: "lift.updated",
        summary: {
          siteId,
          code: "A-01",
          serialNumber: "SN-0001",
          before: { name: "一號車", note: "" },
          after: { name: "一號車", note: "換過電池" },
        },
      }),
    );
  });

  it("可以用 id 查詢單一台自走車；不存在時回傳 null", async () => {
    const created = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
    if (!created.ok) throw new Error("setup failed");

    expect(await rules.queries.findLift(created.value.id)).toEqual(
      expect.objectContaining({ code: "A-01", name: "一號車" }),
    );
    expect(await rules.queries.findLift(created.value.id + 1)).toBeNull();
  });

  it("修改不存在的自走車會失敗，也不寫入操作紀錄", async () => {
    const result = await rules.commands.updateLift(admin, 999, { name: "x", note: "" });

    expect(result).toEqual({
      ok: false,
      error: { code: "lift_not_found", message: "找不到這台自走車" },
    });
    expect(await rules.queries.listAuditLog()).toEqual([]);
  });

  it("名稱空白時拒絕，前後空白會被去掉", async () => {
    expect(await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: " ", note: "" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "自走車名稱不能空白" },
    });

    await rules.commands.createLift(admin, { siteId, serialNumber: " SN-0001 ", code: " A-01 ", name: " 一號車 ", note: " 備註 " });
    expect(await rules.queries.listLifts()).toEqual([
      expect.objectContaining({ serialNumber: "SN-0001", code: "A-01", name: "一號車", note: "備註" }),
    ]);
  });

  it("修改時名稱空白也會被拒絕", async () => {
    const created = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
    if (!created.ok) throw new Error("setup failed");

    const result = await rules.commands.updateLift(admin, created.value.id, { name: "", note: "" });

    expect(result).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "自走車名稱不能空白" },
    });
  });
});

describe("自走車列表的順序", () => {
  it("依廠區的順序、同廠區內依出廠序號自然排序（2 在 10 前面），序號相同時依新增順序；不看車號", async () => {
    // 「A 廠」依名稱排在「北廠」前面
    const southId = (await store.sites.insert({ name: "A 廠", status: "active" })).id;
    const insert = (site: number, serialNumber: string, code: string | null, status: "available" | "retired" = "available") =>
      store.lifts.insert({ siteId: site, serialNumber, code, name: "", note: "", status });
    const north10 = await insert(siteId, "10", "A-01");
    const south1 = await insert(southId, "1", "A-01");
    const north2 = await insert(siteId, "2", "B-09");
    const north2Retired = await insert(siteId, "2", "Z-01", "retired");
    const north9Pending = await insert(siteId, "9", null);

    expect((await rules.queries.listLifts()).map((l) => l.id)).toEqual([south1.id, north2.id, north2Retired.id, north9Pending.id, north10.id]);
  });
});

describe("出廠序號與車號", () => {
  /** 平台上某個角色的使用者 */
  async function onPlatform(role: Role): Promise<CommandContext> {
    const user = await store.users.insert({
      lineUserId: `U-${role}`,
      name: role,
      status: "active",
      role,
      note: "",
      createdAt: admin.now,
    });
    return { actor: { type: "user", userId: user.id }, now: admin.now, channel: "platform" };
  }

  async function lift(input: { serialNumber: string; code?: string; site?: number }) {
    const result = await rules.commands.createLift(admin, {
      siteId: input.site ?? siteId,
      serialNumber: input.serialNumber,
      code: input.code ?? "",
      name: "車",
      note: "",
    });
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }

  it("新增自走車時沒填出廠序號被擋下", async () => {
    expect(await rules.commands.createLift(admin, { siteId, serialNumber: "  ", code: "A-01", name: "一號車", note: "" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "出廠序號不能空白" },
    });
    expect(await rules.queries.listLifts()).toEqual([]);
  });

  it("已除役車的出廠序號可以再新增成一台新的自走車，沒填車號時從進場檢查中開始", async () => {
    const old = await lift({ serialNumber: "SN-0001", code: "A-01" });
    await rules.commands.setLiftStatus(admin, old.id, "retired");

    const result = await rules.commands.createLift(admin, { siteId, serialNumber: "SN-0001", code: "", name: "新車", note: "" });

    expect(result).toMatchObject({ ok: true, value: { serialNumber: "SN-0001", code: null, name: "新車", status: "available" } });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.id).not.toBe(old.id);
    expect(await rules.queries.listLifts()).toHaveLength(2);
  });

  it("用已除役車的出廠序號新增後，舊車和它過去的預約、時間軸、操作紀錄都不變，新車的時間軸只有自己的", async () => {
    const old = await lift({ serialNumber: "SN-0001", code: "A-01" });
    const user = await store.users.insert({ lineUserId: "U-ming", name: "王小明", status: "active", role: "user", note: "", createdAt: admin.now });
    const reserved = await rules.commands.adminReserve(admin, { userId: user.id, liftId: old.id, startDate: "2026-12-10", endDate: "2026-12-11" });
    if (!reserved.ok) throw new Error(reserved.error.message);
    await rules.commands.setLiftStatus(admin, old.id, "retired");
    const snapshot = async () => ({
      lift: await rules.queries.findLift(old.id),
      reservations: await store.reservations.list(),
      timeline: await rules.queries.liftTimeline(old.id, { now: admin.now }),
    });
    const [before, logged] = [await snapshot(), await rules.queries.listAuditLog()];

    const again = await lift({ serialNumber: "SN-0001" });

    expect(await snapshot()).toEqual(before);
    expect(before.reservations).toMatchObject([{ liftId: old.id, liftSerialNumber: "SN-0001", liftCode: "A-01" }]);
    expect((await rules.queries.liftTimeline(again.id, { now: admin.now })).rows.map((e) => e.actionLabel)).toEqual(["新增自走車"]);
    const [latest, ...rest] = await rules.queries.listAuditLog();
    expect(rest).toEqual(logged);
    expect(latest).toMatchObject({ action: "lift.created", target: { type: "lift", id: again.id } });
  });

  it("新增時同廠區有未除役的同序號車（含維修中、進場檢查中）：擋下，訊息寫出廠區和序號，不新增、不寫操作紀錄", async () => {
    await lift({ serialNumber: "SN-0001" });
    await store.lifts.insert({ siteId, serialNumber: "SN-0002", code: "A-02", name: "車", note: "", status: "maintenance" });
    const [lifts, logged] = [await rules.queries.listLifts(), await rules.queries.listAuditLog()];

    for (const serialNumber of [" SN-0001 ", "SN-0002"]) {
      expect(await rules.commands.createLift(admin, { siteId, serialNumber, code: "A-09", name: "新車", note: "" })).toEqual({
        ok: false,
        error: { code: "lift_serial_taken", message: `北廠已經有出廠序號「${serialNumber.trim()}」的自走車` },
      });
    }
    expect(await rules.queries.listLifts()).toEqual(lifts);
    expect(await rules.queries.listAuditLog()).toEqual(logged);
  });

  it("新增時別的廠區有同序號的車、或同廠區只有已除役的同序號車：直接儲存，操作紀錄照常寫入", async () => {
    const south = (await store.sites.insert({ name: "南廠", status: "active" })).id;
    await lift({ serialNumber: "SN-0001", code: "S-01", site: south });
    const old = await lift({ serialNumber: "SN-0001", code: "A-01" });
    await rules.commands.setLiftStatus(admin, old.id, "retired");

    const result = await rules.commands.createLift(admin, { siteId, serialNumber: "SN-0001", code: "A-02", name: "新車", note: "" });

    expect(result).toMatchObject({ ok: true, value: { siteId, serialNumber: "SN-0001", code: "A-02" } });
    if (!result.ok) throw new Error(result.error.message);
    const [latest] = await rules.queries.listAuditLog();
    expect(latest).toMatchObject({ action: "lift.created", target: { type: "lift", id: result.value.id }, summary: { siteId, serialNumber: "SN-0001" } });
    expect((await rules.queries.listLifts()).map((l) => l.serialNumber)).toEqual(["SN-0001", "SN-0001", "SN-0001"]);
  });

  it("除役後，同廠區可以新增同序號的車；除役前被擋下", async () => {
    const old = await lift({ serialNumber: "SN-0001", code: "A-01" });
    const input = { siteId, serialNumber: "SN-0001", code: "A-02", name: "新車", note: "" };

    expect(await rules.commands.createLift(admin, input)).toMatchObject({ ok: false, error: { code: "lift_serial_taken" } });
    await rules.commands.setLiftStatus(admin, old.id, "retired");
    expect(await rules.commands.createLift(admin, input)).toMatchObject({ ok: true, value: { serialNumber: "SN-0001", code: "A-02" } });
  });

  it("送出舊的確認參數也不會繞過同廠區的出廠序號檢查", async () => {
    await lift({ serialNumber: "SN-0001", code: "A-01" });
    const input = { siteId, serialNumber: "SN-0001", code: "A-02", name: "新車", note: "", duplicateSerialConfirmed: true };

    expect(await rules.commands.createLift(admin, input)).toEqual({
      ok: false,
      error: { code: "lift_serial_taken", message: "北廠已經有出廠序號「SN-0001」的自走車" },
    });
    expect(await rules.queries.listLifts()).toHaveLength(1);
  });

  it("車號和出廠序號都和同廠區的車重複時，回車號重複", async () => {
    await lift({ serialNumber: "SN-0001", code: "A-01" });

    expect(await rules.commands.createLift(admin, { siteId, serialNumber: "SN-0001", code: "A-01", name: "車", note: "" })).toEqual({
      ok: false,
      error: { code: "lift_code_taken", message: "北廠已經有車號「A-01」的自走車" },
    });
  });

  it("廠區已滿而且出廠序號重複時，回廠區已滿", async () => {
    for (let i = 0; i < 30; i++) await lift({ serialNumber: `SN-${i}` });

    expect(await rules.commands.createLift(admin, { siteId, serialNumber: "SN-0", code: "", name: "車", note: "" })).toMatchObject({
      ok: false,
      error: { code: "site_full" },
    });
  });

  it("車號可以空著（進場檢查中）；同一廠區兩台都沒有車號不衝突", async () => {
    const a = await lift({ serialNumber: "SN-0001" });
    const b = await lift({ serialNumber: "SN-0002", code: "  " });

    expect([a.code, b.code]).toEqual([null, null]);
    expect(await rules.queries.listLifts()).toHaveLength(2);
  });

  it("車號同一廠區內不能重複；不同廠區可以相同", async () => {
    const south = (await store.sites.insert({ name: "南廠", status: "active" })).id;
    await lift({ serialNumber: "SN-0001", code: "3" });

    const southThree = await rules.commands.createLift(admin, { siteId: south, serialNumber: "SN-0002", code: "3", name: "車", note: "" });
    expect(southThree.ok).toBe(true);
    expect(await rules.commands.createLift(admin, { siteId, serialNumber: "SN-0003", code: "3", name: "車", note: "" })).toEqual({
      ok: false,
      error: { code: "lift_code_taken", message: "北廠已經有車號「3」的自走車" },
    });
  });

  it("車號被已除役的車占用時，新增、改車號、換廠區的說明都標出已除役", async () => {
    const old = await lift({ serialNumber: "SN-0001", code: "A-01" });
    await rules.commands.setLiftStatus(admin, old.id, "retired");
    const south = (await store.sites.insert({ name: "南廠", status: "active" })).id;
    const pending = await lift({ serialNumber: "SN-0002" });
    const southern = await lift({ serialNumber: "SN-0003", site: south });
    const taken = { ok: false, error: { code: "lift_code_taken", message: "北廠已經有車號「A-01」的自走車（已除役）" } };

    expect(await rules.commands.createLift(admin, { siteId, serialNumber: "SN-0004", code: "A-01", name: "車", note: "" })).toEqual(taken);
    expect(await rules.commands.updateLift(admin, pending.id, { name: "車", note: "", code: "A-01" })).toEqual(taken);
    expect(await rules.commands.moveLift(admin, southern.id, { siteId, code: "A-01" })).toEqual(taken);
  });

  it("管理者可以給進場檢查中的車車號，寫進操作紀錄；和同廠區的車號重複時擋下", async () => {
    const pending = await lift({ serialNumber: "SN-0001" });
    await lift({ serialNumber: "SN-0002", code: "A-02" });

    expect(await rules.commands.updateLift(admin, pending.id, { name: "車", note: "", code: "A-02" })).toEqual({
      ok: false,
      error: { code: "lift_code_taken", message: "北廠已經有車號「A-02」的自走車" },
    });
    const result = await rules.commands.updateLift(admin, pending.id, { name: "車", note: "", code: " A-01 " });

    expect(result).toEqual({ ok: true, value: expect.objectContaining({ code: "A-01" }), notifications: [] });
    const [latest] = await rules.queries.listAuditLog();
    expect(latest).toMatchObject({
      action: "lift.updated",
      summary: { serialNumber: "SN-0001", before: { code: null }, after: { code: "A-01" } },
    });
  });

  it("今天起還有有效預約的車不能改車號，預約、收據和推播的車號才會一致；預約都過去了就可以改", async () => {
    const created = await lift({ serialNumber: "SN-0001", code: "A-01" });
    const registered = await rules.commands.registerUser(admin, { lineUserId: "U-ming", name: "王小明", phone: "0912345678", trade: "partition" });
    if (!registered.ok) throw new Error(registered.error.message);
    await rules.commands.activateUser(admin, registered.value.id);
    const reserved = await rules.commands.adminReserve(admin, { userId: registered.value.id, liftId: created.id, startDate: "2026-12-13", endDate: "2026-12-15" });
    if (!reserved.ok) throw new Error(reserved.error.message);
    const before = await rules.queries.listAuditLog();

    expect(await rules.commands.updateLift(admin, created.id, { name: "車", note: "", code: "A-99" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "北廠 SN-0001 今天起還有預約，不能改車號；等這些預約結束或取消後再改" },
    });
    expect((await rules.queries.findLift(created.id))?.code).toBe("A-01");
    expect(await rules.queries.listAuditLog()).toEqual(before);
    // 車號不變時，名稱和備註照樣可以改
    expect((await rules.commands.updateLift(admin, created.id, { name: "新名稱", note: "", code: "A-01" })).ok).toBe(true);

    // 預約的日子都過去以後（12/16 起）就可以改
    const later: CommandContext = { ...admin, now: new Date("2026-12-16T09:00:00+08:00") };
    expect(await rules.commands.updateLift(later, created.id, { name: "新名稱", note: "", code: "A-99" })).toMatchObject({ ok: true, value: { code: "A-99" } });
  });

  it("管理者不能修改出廠序號", async () => {
    const created = await lift({ serialNumber: "SN-0001", code: "A-01" });
    const manager = await onPlatform("manager");

    expect(await rules.commands.correctLiftSerialNumber(manager, created.id, "SN-9999")).toEqual({
      ok: false,
      error: { code: "forbidden", message: "只有最高管理者可以修正出廠序號" },
    });
    expect((await rules.queries.findLift(created.id))?.serialNumber).toBe("SN-0001");
  });

  it("最高管理者可以修正出廠序號，寫入操作紀錄", async () => {
    const created = await lift({ serialNumber: "TEMP-1", code: "A-01" });
    const superManager = await onPlatform("super_manager");

    const result = await rules.commands.correctLiftSerialNumber(superManager, created.id, " SN-0001 ");

    expect(result).toEqual({ ok: true, value: expect.objectContaining({ serialNumber: "SN-0001" }), notifications: [] });
    const [latest] = await rules.queries.listAuditLog();
    expect(latest).toMatchObject({
      actor: superManager.actor,
      actorRole: "super_manager",
      action: "lift.updated",
      target: { type: "lift", id: created.id },
      summary: { siteId, code: "A-01", before: { serialNumber: "TEMP-1" }, after: { serialNumber: "SN-0001" } },
    });
  });

  it("修正成同廠區其他未除役的車的出廠序號：擋下，訊息寫出廠區和序號，不修改、不寫操作紀錄；送出舊的確認參數也一樣", async () => {
    const created = await lift({ serialNumber: "TEMP-1", code: "A-01" });
    await lift({ serialNumber: "SN-0002", code: "A-02" });
    const superManager = await onPlatform("super_manager");
    const logged = await rules.queries.listAuditLog();
    const taken = { ok: false, error: { code: "lift_serial_taken", message: "北廠已經有出廠序號「SN-0002」的自走車" } };

    expect(await rules.commands.correctLiftSerialNumber(superManager, created.id, "SN-0002")).toEqual(taken);
    const confirmation = { duplicateSerialConfirmed: true } as Record<string, unknown>;
    const correct = rules.commands.correctLiftSerialNumber as (...args: unknown[]) => ReturnType<typeof rules.commands.correctLiftSerialNumber>;
    expect(await correct(superManager, created.id, "SN-0002", confirmation)).toEqual(taken);
    expect(await rules.queries.findLift(created.id)).toEqual(created);
    expect(await rules.queries.listAuditLog()).toEqual(logged);
  });

  it("修正成別的廠區的車的出廠序號時直接儲存，操作紀錄記下修改前後的序號", async () => {
    const south = (await store.sites.insert({ name: "南廠", status: "active" })).id;
    await lift({ serialNumber: "SN-0002", code: "S-01", site: south });
    const created = await lift({ serialNumber: "TEMP-1", code: "A-01" });
    const superManager = await onPlatform("super_manager");

    expect(await rules.commands.correctLiftSerialNumber(superManager, created.id, "SN-0002")).toMatchObject({
      ok: true,
      value: { id: created.id, serialNumber: "SN-0002" },
    });
    const [latest] = await rules.queries.listAuditLog();
    expect(latest).toMatchObject({
      action: "lift.updated",
      target: { type: "lift", id: created.id },
      summary: { before: { serialNumber: "TEMP-1" }, after: { serialNumber: "SN-0002" } },
    });
  });

  it("修正成和已除役車相同的出廠序號時直接儲存；再用這台車自己的序號儲存也不會被擋下，不多寫操作紀錄", async () => {
    const old = await lift({ serialNumber: "SN-0001", code: "A-01" });
    await rules.commands.setLiftStatus(admin, old.id, "retired");
    const created = await lift({ serialNumber: "TEMP-1", code: "A-02" });
    const superManager = await onPlatform("super_manager");

    expect(await rules.commands.correctLiftSerialNumber(superManager, created.id, "SN-0001")).toMatchObject({ ok: true, value: { id: created.id, serialNumber: "SN-0001" } });
    const logged = await rules.queries.listAuditLog();
    expect(await rules.commands.correctLiftSerialNumber(superManager, created.id, " SN-0001 ")).toEqual({
      ok: true,
      value: { ...created, serialNumber: "SN-0001" },
      notifications: [],
    });
    expect(await rules.queries.listAuditLog()).toEqual(logged);
    expect(await rules.queries.findLift(old.id)).toEqual({ ...old, status: "retired" });
  });

  it("系統管理員也可以修正出廠序號；修正成空白被擋下", async () => {
    const created = await lift({ serialNumber: "TEMP-1", code: "A-01" });

    expect(await rules.commands.correctLiftSerialNumber(admin, created.id, " ")).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "出廠序號不能空白" },
    });
    expect((await rules.commands.correctLiftSerialNumber(admin, created.id, "SN-0001")).ok).toBe(true);
  });
});

describe("出廠序號和車號的全形字與連續空白（#280）", () => {
  const create = (serialNumber: string, code = "") =>
    rules.commands.createLift(admin, { siteId, serialNumber, code, name: "車", note: "" });

  async function created(serialNumber: string, code = "") {
    const result = await create(serialNumber, code);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }

  const serialTaken = (serialNumber: string) => ({
    ok: false,
    error: { code: "lift_serial_taken", message: `北廠已經有出廠序號「${serialNumber}」的自走車` },
  });

  it.each([
    { title: "全形數字", typed: "１９８２７", saved: "19827" },
    { title: "全形英文字母和符號，大小寫不變", typed: "ＳＮ－ａ１／（２）", saved: "SN-a1/(2)" },
    { title: "中間的連續空白", typed: "L  26275   X", saved: "L 26275 X" },
    { title: "全形空白", typed: "　L　　26275　X　", saved: "L 26275 X" },
  ])("新增時整理出廠序號再儲存：$title", async ({ typed, saved }) => {
    expect((await created(typed)).serialNumber).toBe(saved);
  });

  it("同廠區已有「19827」時，新增全形的「１９８２７」被擋下，不新增、不寫操作紀錄", async () => {
    await created("19827");
    const [lifts, logged] = [await rules.queries.listLifts(), await rules.queries.listAuditLog()];

    expect(await create("１９８２７")).toEqual(serialTaken("19827"));
    expect(await rules.queries.listLifts()).toEqual(lifts);
    expect(await rules.queries.listAuditLog()).toEqual(logged);
  });

  it("修正出廠序號時也先整理：和同廠區的車重複時擋下，沒有重複時存成整理後的序號", async () => {
    await created("19827");
    const other = await created("TEMP-1");

    expect(await rules.commands.correctLiftSerialNumber(admin, other.id, "１９８２７")).toEqual(serialTaken("19827"));
    expect(await rules.queries.findLift(other.id)).toEqual(other);

    expect(await rules.commands.correctLiftSerialNumber(admin, other.id, "Ｌ  ２６２７５")).toMatchObject({
      ok: true,
      value: { serialNumber: "L 26275" },
    });
  });

  it("新增和修改車號時用同樣的方式整理，再檢查同廠區重複", async () => {
    const codeTaken = { ok: false, error: { code: "lift_code_taken", message: "北廠已經有車號「A 01」的自走車" } };
    expect((await created("SN-1", "Ａ　 ０１")).code).toBe("A 01");
    expect(await create("SN-2", "Ａ  01")).toEqual(codeTaken);

    const pending = await created("SN-2");
    const edit = (code: string) => rules.commands.updateLift(admin, pending.id, { name: "車", note: "", code });
    expect(await edit("A ０１")).toEqual(codeTaken);
    expect(await edit("１０")).toMatchObject({ ok: true, value: { code: "10" } });
  });

  it("之前存進去的全形車號沒有改動時，只改備註不會改到車號（已除役的車也能改備註）", async () => {
    const old = await store.lifts.insert({ siteId, serialNumber: "SN-1", code: "１０", name: "車", note: "", status: "retired" });

    expect(await rules.commands.updateLift(admin, old.id, { name: "車", note: "已歸還", code: "１０" })).toMatchObject({
      ok: true,
      value: { code: "１０", note: "已歸還" },
    });
  });
});

describe("編輯自走車時沒有改變的欄位", () => {
  const input = { name: "一號車", note: "停在 B1", code: "A-01" };

  async function saved() {
    const created = await rules.commands.createLift(admin, { siteId, serialNumber: "SN-0001", ...input });
    if (!created.ok) throw new Error(created.error.message);
    return created.value;
  }

  it("只改出廠序號時，操作紀錄只多一筆，寫出廠序號的變更", async () => {
    const car = await saved();
    const logged = await rules.queries.listAuditLog();

    // 編輯表單先修正出廠序號，再送出其他欄位
    expect((await rules.commands.correctLiftSerialNumber(admin, car.id, "SN-0002")).ok).toBe(true);
    const result = await rules.commands.updateLift(admin, car.id, input);

    expect(result).toEqual({ ok: true, value: { ...car, serialNumber: "SN-0002" }, notifications: [] });
    const [latest, ...rest] = await rules.queries.listAuditLog();
    expect(rest).toEqual(logged);
    expect(latest).toMatchObject({ action: "lift.updated", target: { type: "lift", id: car.id } });
    expect(latest.summary).toEqual({
      siteId,
      code: "A-01",
      serialNumber: "SN-0002",
      before: { serialNumber: "SN-0001" },
      after: { serialNumber: "SN-0002" },
    });
  });

  it("同時改出廠序號和備註時，多兩筆，各自寫出自己的變更", async () => {
    const car = await saved();
    const logged = await rules.queries.listAuditLog();

    await rules.commands.correctLiftSerialNumber(admin, car.id, "SN-0002");
    await rules.commands.updateLift(admin, car.id, { ...input, note: "換過電池" });

    const [second, first, ...rest] = await rules.queries.listAuditLog();
    expect(rest).toEqual(logged);
    expect(first.summary).toMatchObject({ before: { serialNumber: "SN-0001" }, after: { serialNumber: "SN-0002" } });
    expect(second.summary).toEqual({
      siteId,
      code: "A-01",
      serialNumber: "SN-0002",
      before: { name: "一號車", note: "停在 B1" },
      after: { name: "一號車", note: "換過電池" },
    });
  });

  it.each([
    { title: "給相同的車號", raw: input },
    { title: "沒有給車號", raw: { name: input.name, note: input.note } },
    { title: "只多了頭尾空白", raw: { name: " 一號車 ", note: " 停在 B1 ", code: " A-01 " } },
  ])("全部相同時儲存成功、回傳目前的資料，不寫操作紀錄：$title", async ({ raw }) => {
    const car = await saved();
    const logged = await rules.queries.listAuditLog();

    expect(await rules.commands.updateLift(admin, car.id, raw)).toEqual({ ok: true, value: car, notifications: [] });
    expect(await rules.queries.listAuditLog()).toEqual(logged);
  });

  it.each([
    {
      title: "名稱",
      change: { name: "新名稱" },
      before: { name: "一號車", note: "停在 B1" },
      after: { name: "新名稱", note: "停在 B1" },
    },
    {
      title: "備註",
      change: { note: "" },
      before: { name: "一號車", note: "停在 B1" },
      after: { name: "一號車", note: "" },
    },
    {
      title: "車號",
      change: { code: "A-02" },
      before: { name: "一號車", note: "停在 B1", code: "A-01" },
      after: { name: "一號車", note: "停在 B1", code: "A-02" },
    },
  ])("只有一個欄位改變時照樣寫一筆，摘要格式不變：$title", async ({ change, before, after }) => {
    const car = await saved();
    const logged = await rules.queries.listAuditLog();

    expect((await rules.commands.updateLift(admin, car.id, { ...input, ...change })).ok).toBe(true);

    const [latest, ...rest] = await rules.queries.listAuditLog();
    expect(rest).toEqual(logged);
    expect(latest.summary).toEqual({ siteId, code: after.code ?? "A-01", serialNumber: "SN-0001", before, after });
  });

  it("沒有權限的人用相同的值儲存，仍然被拒絕", async () => {
    const car = await saved();
    const user = await store.users.insert({ lineUserId: "U-ming", name: "王小明", status: "active", role: "user", note: "", createdAt: admin.now });

    expect(
      await rules.commands.updateLift({ actor: { type: "user", userId: user.id }, now: admin.now }, car.id, input),
    ).toEqual({ ok: false, error: { code: "forbidden", message: "只有管理者可以執行這個動作" } });
  });
});
