import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { CommandContext } from "./types";

const admin: CommandContext = {
  actor: { type: "admin", adminId: 1 },
  now: new Date("2026-12-13T09:00:00+08:00"),
};

let rules: ReservationRules;
let siteId: number;

beforeEach(async () => {
  const store = createMemoryStore();
  // 直接放進儲存，不經過規則模組，操作紀錄裡只有測試本身的動作
  siteId = (await store.sites.insert({ name: "北廠", status: "active" })).id;
  rules = createReservationRules(store);
});

describe("自走車管理", () => {
  it("管理者新增的自走車會出現在列表中，狀態為可預約", async () => {
    const result = await rules.commands.createLift(admin, {
      siteId,
      code: "A-01",
      name: "一號車",
      note: "停在 B1",
    });

    expect(result.ok).toBe(true);
    expect(await rules.queries.listLifts()).toEqual([
      expect.objectContaining({ siteId, code: "A-01", name: "一號車", note: "停在 B1", status: "available" }),
    ]);
  });

  it("編號重複時拒絕新增，並說明原因", async () => {
    await rules.commands.createLift(admin, { siteId, code: "A-01", name: "一號車", note: "" });

    const result = await rules.commands.createLift(admin, { siteId, code: "A-01", name: "另一台", note: "" });

    expect(result).toEqual({
      ok: false,
      error: { code: "lift_code_taken", message: "北廠已經有編號「A-01」的自走車" },
    });
    expect(await rules.queries.listLifts()).toHaveLength(1);
  });

  it("新增自走車會寫入操作紀錄：誰、何時、哪台、什麼動作", async () => {
    const result = await rules.commands.createLift(admin, { siteId, code: "A-01", name: "一號車", note: "" });
    if (!result.ok) throw new Error("setup failed");

    expect(await rules.queries.listAuditLog()).toEqual([
      expect.objectContaining({
        actor: { type: "admin", adminId: 1 },
        occurredAt: new Date("2026-12-13T09:00:00+08:00"),
        target: { type: "lift", id: result.value.id },
        action: "lift.created",
        summary: { siteId, siteName: "北廠", code: "A-01", name: "一號車", note: "" },
      }),
    ]);
  });

  it("編號重複而被拒絕時，不寫入操作紀錄", async () => {
    await rules.commands.createLift(admin, { siteId, code: "A-01", name: "一號車", note: "" });
    await rules.commands.createLift(admin, { siteId, code: "A-01", name: "另一台", note: "" });

    expect(await rules.queries.listAuditLog()).toHaveLength(1);
  });

  it("管理者可以修改自走車的名稱和備註，編號不變", async () => {
    const created = await rules.commands.createLift(admin, { siteId, code: "A-01", name: "一號車", note: "" });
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
    const created = await rules.commands.createLift(admin, { siteId, code: "A-01", name: "一號車", note: "" });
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
          before: { name: "一號車", note: "" },
          after: { name: "一號車", note: "換過電池" },
        },
      }),
    );
  });

  it("可以用 id 查詢單一台自走車；不存在時回傳 null", async () => {
    const created = await rules.commands.createLift(admin, { siteId, code: "A-01", name: "一號車", note: "" });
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

  it("編號或名稱空白時拒絕，前後空白會被去掉", async () => {
    expect(await rules.commands.createLift(admin, { siteId, code: "  ", name: "一號車", note: "" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "自走車編號不能空白" },
    });
    expect(await rules.commands.createLift(admin, { siteId, code: "A-01", name: " ", note: "" })).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "自走車名稱不能空白" },
    });

    await rules.commands.createLift(admin, { siteId, code: " A-01 ", name: " 一號車 ", note: " 備註 " });
    expect(await rules.queries.listLifts()).toEqual([
      expect.objectContaining({ code: "A-01", name: "一號車", note: "備註" }),
    ]);
  });

  it("修改時名稱空白也會被拒絕", async () => {
    const created = await rules.commands.createLift(admin, { siteId, code: "A-01", name: "一號車", note: "" });
    if (!created.ok) throw new Error("setup failed");

    const result = await rules.commands.updateLift(admin, created.value.id, { name: "", note: "" });

    expect(result).toEqual({
      ok: false,
      error: { code: "invalid_input", message: "自走車名稱不能空白" },
    });
  });
});
