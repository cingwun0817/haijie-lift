import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { AUDIT_LOG_PAGE_SIZE, createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, Lift, Site, User } from "./types";
import { testSerialNumber } from "@/reservation/test-serial";

// 台灣時間 2026-12-13（日）早上 9 點
const now = new Date("2026-12-13T09:00:00+08:00");
const admin = (at: Date = now): CommandContext => ({ actor: { type: "admin", adminId: 1 }, now: at });
const chat = (u: User, at: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "chat", now: at });
const platform = (u: User, at: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "platform", now: at });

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

async function site(name: string, at?: Date): Promise<Site> {
  return ok(await rules.commands.createSite(admin(at), { name }));
}

async function lift(s: Site, code: string, at?: Date): Promise<Lift> {
  return ok(await rules.commands.createLift(admin(at), { siteId: s.id, serialNumber: testSerialNumber(), code, name: `${code} 號車`, note: "" }));
}

async function user(name: string, at: Date = now): Promise<User> {
  const u = ok(await rules.commands.registerUser({ now: at }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" }));
  return ok(await rules.commands.activateUser(admin(at), u.id));
}

const labels = (rows: { actionLabel: string; targetLabel: string }[]) => rows.map((r) => `${r.actionLabel}｜${r.targetLabel}`);

describe("操作紀錄頁", () => {
  it("依時間由新到舊列出；操作者顯示目前的名字、當時的角色和操作管道，系統管理員顯示「系統管理員」", async () => {
    const north = await site("北廠", new Date("2026-12-13T08:00:00+08:00"));
    const a01 = await lift(north, "A-01", new Date("2026-12-13T08:01:00+08:00"));
    const ming = await user("王小明", new Date("2026-12-13T08:02:00+08:00"));
    ok(await rules.commands.reserve(chat(ming, new Date("2026-12-13T09:00:00+08:00")), { liftId: a01.id, startDate: "2026-12-14" , endDate: "2026-12-14" }));
    // 改名之後，舊紀錄顯示新名字
    ok(await rules.commands.updateUser(admin(new Date("2026-12-13T10:00:00+08:00")), ming.id, { name: "王大明", note: "" }));

    const { rows, truncated } = await rules.queries.auditLogPage();

    expect(truncated).toBe(false);
    expect(labels(rows)).toEqual([
      "修改使用者資料｜使用者 王大明",
      "預約｜預約 2026-12-14 北廠 A-01（王大明）",
      "啟用使用者｜使用者 王大明",
      "加入｜使用者 王大明",
      "新增自走車｜自走車 北廠 A-01",
      "新增廠區｜廠區 北廠",
    ]);
    const [renamed, reserved] = rows;
    expect(renamed).toMatchObject({ actorName: "系統管理員", actorRoleLabel: "系統管理員", channelLabel: "平台", detail: "名字：王小明 → 王大明" });
    expect(reserved).toMatchObject({ actorName: "王大明", actorRoleLabel: "使用者", channelLabel: "聊天室" });
  });

  it("管理者在平台的操作標示為管理者", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const boss = await user("陳主任");
    await store.users.update(boss.id, { role: "manager" });

    ok(await rules.commands.setLiftStatus(platform(boss), a01.id, "maintenance"));

    const [row] = (await rules.queries.auditLogPage()).rows;
    expect(row).toMatchObject({
      actorName: "陳主任",
      actorRoleLabel: "管理者",
      channelLabel: "平台",
      actionLabel: "設定維修中",
      targetLabel: "自走車 北廠 A-01",
    });
  });

  it("可以依日期範圍（台灣時間，含頭尾）、使用者、自走車、廠區、動作、角色、管道篩選", async () => {
    const north = await site("北廠", new Date("2026-12-10T23:59:00+08:00"));
    const south = await site("南廠", new Date("2026-12-11T00:00:00+08:00"));
    const a01 = await lift(north, "A-01", new Date("2026-12-11T10:00:00+08:00"));
    const b01 = await lift(south, "B-01", new Date("2026-12-12T23:59:00+08:00"));
    const ming = await user("王小明", new Date("2026-12-13T00:00:00+08:00"));
    ok(await rules.commands.reserve(chat(ming), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" }));
    ok(await rules.commands.reportRepair(chat(ming), { liftId: b01.id, description: "異音" }));

    const page = async (query: Parameters<ReservationRules["queries"]["auditLogPage"]>[0]) =>
      labels((await rules.queries.auditLogPage(query)).rows);

    expect(await page({ from: "2026-12-11", to: "2026-12-12" })).toEqual([
      "新增自走車｜自走車 南廠 B-01",
      "新增自走車｜自走車 北廠 A-01",
      "新增廠區｜廠區 南廠",
    ]);
    expect(await page({ from: "2026-12-13" })).toEqual([
      "報修｜報修 南廠 B-01",
      "預約｜預約 2026-12-14 北廠 A-01（王小明）",
      "啟用使用者｜使用者 王小明",
      "加入｜使用者 王小明",
    ]);
    expect(await page({ to: "2026-12-10" })).toEqual(["新增廠區｜廠區 北廠"]);
    // 格式不對的日期忽略
    expect(await page({ from: "2026-13-01", to: "abc" })).toHaveLength(8);
    expect(await page({ userId: ming.id, channel: "chat" })).toEqual([
      "報修｜報修 南廠 B-01",
      "預約｜預約 2026-12-14 北廠 A-01（王小明）",
      "加入｜使用者 王小明",
    ]);
    expect(await page({ userId: ming.id, channel: "platform" })).toEqual(["啟用使用者｜使用者 王小明"]);
    expect(await page({ liftId: a01.id })).toEqual(["預約｜預約 2026-12-14 北廠 A-01（王小明）", "新增自走車｜自走車 北廠 A-01"]);
    expect(await page({ siteId: south.id })).toEqual(["報修｜報修 南廠 B-01", "新增自走車｜自走車 南廠 B-01", "新增廠區｜廠區 南廠"]);
    expect(await page({ action: "repair.reported" })).toEqual(["報修｜報修 南廠 B-01"]);
    expect(await page({ actorRole: "user" })).toEqual([
      "報修｜報修 南廠 B-01",
      "預約｜預約 2026-12-14 北廠 A-01（王小明）",
      "加入｜使用者 王小明",
    ]);
    expect(await page({ channel: "platform", from: "2026-12-13" })).toEqual(["啟用使用者｜使用者 王小明"]);
  });

  it(`最多列出 ${AUDIT_LOG_PAGE_SIZE} 筆最新的紀錄，超過時標示 truncated`, async () => {
    const base = { actor: { type: "admin", adminId: 1 } as const, actorRole: "system_admin" as const, channel: "platform" as const, action: "site.enabled" as const, target: { type: "site", id: 1 } as const, summary: {} };
    for (let i = 0; i < AUDIT_LOG_PAGE_SIZE + 1; i++) {
      await store.auditLog.append({ ...base, occurredAt: new Date(Date.UTC(2026, 11, 1, 0, i)) });
    }

    const { rows, truncated } = await rules.queries.auditLogPage();

    expect(truncated).toBe(true);
    expect(rows).toHaveLength(AUDIT_LOG_PAGE_SIZE);
    expect(rows[0].entry.occurredAt).toEqual(new Date(Date.UTC(2026, 11, 1, 0, AUDIT_LOG_PAGE_SIZE)));
    expect((await rules.queries.auditLogPage({ from: "2026-12-02" })).truncated).toBe(false);
  });

  it("查詢不會改變操作紀錄", async () => {
    await site("北廠");
    const before = await store.auditLog.list();

    await rules.queries.auditLogPage({ from: "2026-12-01" });
    await rules.queries.listAuditLog({ action: "site.created" });

    expect(await store.auditLog.list()).toEqual(before);
  });
});
