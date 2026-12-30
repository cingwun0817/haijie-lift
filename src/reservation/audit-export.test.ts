import { beforeEach, describe, expect, it } from "vitest";
import { auditLogCsv } from "./audit-csv";
import { createMemoryStore } from "./memory-store";
import { AUDIT_LOG_PAGE_SIZE, createReservationRules, type AuditLogQuery, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, Lift, Role, Site, User } from "./types";

// 台灣時間 2026-12-15（二）下午 2 點 3 分 22 秒
const now = new Date("2026-12-15T14:03:22+08:00");
const at = (s: string) => new Date(`${s}+08:00`);
const admin = (when: Date = now): CommandContext => ({ actor: { type: "admin", adminId: 1 }, now: when });
const chat = (u: User, when: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "chat", now: when });
const platform = (u: User, when: Date = now): CommandContext => ({ actor: { type: "user", userId: u.id }, channel: "platform", now: when });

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
  return ok(await rules.commands.createLift(admin(when), { siteId: s.id, serialNumber: `SN-${s.name}-${code}`, code, name: `${code} 號車`, note: "" }));
}

async function user(name: string, when: Date = now, role: Role = "user"): Promise<User> {
  const u = ok(await rules.commands.registerUser({ now: when }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" }));
  ok(await rules.commands.activateUser(admin(when), u.id));
  if (role !== "user") ok(await rules.commands.changeUserRole(admin(when), u.id, role));
  return (await store.users.findById(u.id))!;
}

async function exportCsv(ctx: CommandContext, query: AuditLogQuery = {}): Promise<string> {
  return auditLogCsv(ok(await rules.commands.exportAuditLog(ctx, query)));
}

/** 去掉 BOM、拆成每一列；欄位裡沒有逗號或換行時可以直接用 */
const lines = (csv: string) => csv.replace(/^﻿/, "").split("\r\n");

const HEADER = "紀錄編號,時間,操作者,操作者角色,操作管道,動作,廠區,出廠序號,車號,自走車名稱,預約日期範圍,對象使用者,內容說明";

describe("操作紀錄下載 CSV", () => {
  it("以 BOM 開頭，欄位依 spec 5.8 的順序（出廠序號在車號前面；出廠序號是車子現在的，車號是當時的）；時間為台灣時間到秒；人名、車名用現在的名字；每列以 CRLF 結尾", async () => {
    const north = await site("北廠", at("2026-12-01T08:00:00"));
    const south = await site("南廠", at("2026-12-01T08:00:01"));
    const a01 = await lift(north, "A-01", at("2026-12-01T09:00:00"));
    const a03 = await lift(north, "A-03", at("2026-12-01T09:00:01"));
    const ming = await user("王小明", at("2026-12-01T10:00:00"));
    const boss = await user("陳主任", at("2026-12-01T10:00:01"), "manager");
    const r = ok(await rules.commands.reserve(chat(ming, at("2026-12-10T08:00:00")), { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14", note: "早上用" }));
    ok(await rules.commands.reassignReservation(platform(boss, at("2026-12-10T09:30:05")), r.id, a03.id));
    ok(await rules.commands.moveLift(admin(at("2026-12-11T08:00:00")), a01.id, { siteId: south.id }));
    ok(await rules.commands.disableUser(platform(boss, at("2026-12-12T08:00:00")), ming.id));
    // 改名之後，舊紀錄顯示新名字
    ok(await rules.commands.updateUser(admin(at("2026-12-13T08:00:00")), ming.id, { name: "王大明", note: "" }));
    ok(await rules.commands.updateLift(admin(at("2026-12-13T08:00:01")), a03.id, { name: "三號車", note: "" }));

    const csv = await exportCsv(platform(boss), { from: "2026-12-10" });

    expect(csv.startsWith("﻿紀錄編號,")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    expect(lines(csv)).toEqual([
      HEADER,
      expect.stringMatching(/^\d+,2026-12-13 08:00:01,系統管理員,系統管理員,平台,修改自走車,北廠,SN-北廠-A-03,A-03,三號車,,,名稱：A-03 號車 → 三號車$/),
      expect.stringMatching(/^\d+,2026-12-13 08:00:00,系統管理員,系統管理員,平台,修改使用者資料,,,,,,王大明,名字：王小明 → 王大明$/),
      expect.stringMatching(/^\d+,2026-12-12 08:00:00,陳主任,管理者,平台,停用使用者,,,,,,王大明,連帶取消 1 筆預約$/),
      expect.stringMatching(/^\d+,2026-12-12 08:00:00,陳主任,管理者,平台,取消預約,北廠,SN-北廠-A-03,A-03,三號車,2026-12-14,王大明,原因：使用者被停用$/),
      // 換廠區後車號清空（進場檢查中）：車號欄空著
      expect.stringMatching(/^\d+,2026-12-11 08:00:00,系統管理員,系統管理員,平台,換廠區,南廠,SN-北廠-A-01,,A-01 號車,,,廠區：北廠 → 南廠；車號：A-01 → 進場檢查中$/),
      expect.stringMatching(/^\d+,2026-12-10 09:30:05,陳主任,管理者,平台,改派預約,北廠,SN-北廠-A-03,A-03,三號車,2026-12-14,王大明,自走車：北廠 SN-北廠-A-01 → 北廠 SN-北廠-A-03$/),
      // 預約的車之後換了廠區、清空了車號：仍然是預約當時的廠區和車號
      expect.stringMatching(/^\d+,2026-12-10 08:00:00,王大明,使用者,聊天室,預約,北廠,SN-北廠-A-01,A-01,A-01 號車,2026-12-14,王大明,備註：早上用$/),
      "",
    ]);
    // 第一欄是紀錄編號，依時間由新到舊
    const ids = lines(csv).slice(1, -1).map((l) => Number(l.split(",")[0]));
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
  });

  it("最高管理者修正過出廠序號：舊紀錄的出廠序號欄是車子現在的，車號欄仍是當時的", async () => {
    const north = await site("北廠", at("2026-12-01T08:00:00"));
    const a01 = await lift(north, "A-01", at("2026-12-01T09:00:00"));
    const ming = await user("王小明", at("2026-12-01T10:00:00"));
    ok(await rules.commands.reserve(chat(ming, at("2026-12-10T08:00:00")), { liftId: a01.id, startDate: "2026-12-10", endDate: "2026-12-10" }));
    ok(await rules.commands.updateLift(admin(at("2026-12-11T08:00:00")), a01.id, { code: "B-02", name: "A-01 號車", note: "" }));
    ok(await rules.commands.correctLiftSerialNumber(admin(at("2026-12-12T08:00:00")), a01.id, "19827"));

    const csv = lines(await exportCsv(admin(), { from: "2026-12-10", action: "reservation.created" }));

    expect(csv[1]).toMatch(/^\d+,2026-12-10 08:00:00,王小明,使用者,聊天室,預約,北廠,19827,A-01,A-01 號車,2026-12-10,王小明,$/);
  });

  it("一段預約：第 11 欄是預約日期範圍；提早結束、取消其中幾天、改派其中幾天的內容說明寫出處理的是哪幾天", async () => {
    const north = await site("北廠", at("2026-12-01T08:00:00"));
    const south = await site("南廠", at("2026-12-01T08:00:01"));
    const a03 = await lift(north, "3", at("2026-12-01T09:00:00"));
    const b05 = await lift(south, "5", at("2026-12-01T09:00:01"));
    const ming = await user("王小明", at("2026-12-01T10:00:00"));
    const hua = await user("李小華", at("2026-12-01T10:00:01"));
    const r = ok(await rules.commands.reserve(chat(ming, at("2026-12-10T08:00:00")), { liftId: a03.id, startDate: "2026-12-20", endDate: "2026-12-25" }));
    ok(await rules.commands.reassignReservation(admin(at("2026-12-10T09:00:00")), r.id, b05.id, { from: "2026-12-22", to: "2026-12-23" }));
    ok(await rules.commands.adminCancelReservation(admin(at("2026-12-10T10:00:00")), r.id, { from: "2026-12-21", to: "2026-12-21" }));
    const h = ok(await rules.commands.reserve(chat(hua, at("2026-12-14T08:00:00")), { liftId: a03.id, startDate: "2026-12-14", endDate: "2026-12-17" }));
    ok(await rules.commands.endReservationEarly(chat(hua, at("2026-12-15T08:00:00")), h.id));

    const csv = lines(await exportCsv(admin(), { from: "2026-12-10" })).slice(1, -1);
    const cols = (row: string) => row.split(",");

    expect(csv.map((row) => [cols(row)[5], cols(row)[10], cols(row)[12]])).toEqual([
      ["提早結束", "2026-12-14 – 2026-12-17", "提早結束：2026-12-16 起釋出"],
      ["預約", "2026-12-14 – 2026-12-17", ""],
      ["取消預約", "2026-12-20 – 2026-12-21", "取消 2026-12-21"],
      ["改派預約", "2026-12-20 – 2026-12-25", expect.stringMatching(/^改派 2026-12-22 – 2026-12-23：北廠 SN-北廠-3 → 南廠 SN-南廠-5；拆出預約 #\d+、#\d+$/)],
      ["預約", "2026-12-20 – 2026-12-25", ""],
    ]);
  });

  it("不含電話：加入、修改使用者資料的紀錄不放電話", async () => {
    const ming = await user("王小明", at("2026-12-01T10:00:00"));
    ok(await rules.commands.updateUser(admin(at("2026-12-02T10:00:00")), ming.id, { name: "王小明", note: "", phone: "0987654321" }));

    const csv = await exportCsv(admin());

    expect(csv).not.toMatch(/0912345678|0987654321|電話/);
    expect(lines(csv)).toContainEqual(expect.stringMatching(/,加入,,,,,,王小明,工種：隔間組裝$/));
  });

  it("工種是工務的加入和改成工務的修改，內容說明都寫「工務」", async () => {
    ok(await rules.commands.registerUser({ now: at("2026-12-01T10:00:00") }, { lineUserId: "U-華", name: "李小華", phone: "0912345678", trade: "public_works" }));
    const ming = await user("王小明", at("2026-12-01T11:00:00"));
    ok(await rules.commands.updateUser(admin(at("2026-12-02T10:00:00")), ming.id, { name: "王小明", note: "", trade: "public_works" }));

    const csv = lines(await exportCsv(admin()));

    expect(csv).toContainEqual(expect.stringMatching(/,加入,,,,,,李小華,工種：工務$/));
    expect(csv).toContainEqual(expect.stringMatching(/,王小明,工種：隔間組裝 → 工務$/));
  });

  it("內容含逗號、雙引號、換行時，用雙引號包起來，雙引號重複一次", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const ming = await user("王,小明");
    ok(await rules.commands.reportRepair(chat(ming), { liftId: a01.id, description: '輪子"卡住",\n無法移動' }));

    const csv = await exportCsv(admin(), { action: "repair.reported" });

    expect(csv.replace(/^﻿/, "")).toMatch(
      /^紀錄編號,.*\r\n\d+,2026-12-15 14:03:22,"王,小明",使用者,聊天室,報修,北廠,SN-北廠-A-01,A-01,A-01 號車,,,"故障描述：輪子""卡住"",\n無法移動"\r\n$/,
    );
  });

  it("內容以 = + - @ 開頭時前面加上單引號，Excel 開啟時不會當成公式", async () => {
    const north = await site("北廠");
    const a01 = await lift(north, "A-01");
    const ming = await user("=HYPERLINK(\"http://x\")");
    ok(await rules.commands.reserve(chat(ming), { liftId: a01.id, startDate: "2026-12-16", endDate: "2026-12-16", note: "@SUM(1+1)" }));
    ok(await rules.commands.updateLift(admin(), a01.id, { name: "+1", note: "" }));

    const csv = await exportCsv(admin(), { action: "reservation.created" });

    expect(lines(csv)[1]).toMatch(/^\d+,2026-12-15 14:03:22,"'=HYPERLINK\(""http:\/\/x""\)",使用者,聊天室,預約,北廠,SN-北廠-A-01,A-01,'\+1,2026-12-16,"'=HYPERLINK\(""http:\/\/x""\)",備註：@SUM\(1\+1\)$/);
  });

  it("依畫面上的篩選條件輸出符合的全部紀錄，不受每頁筆數限制", async () => {
    const north = await site("北廠", at("2026-11-01T08:00:00"));
    const a01 = await lift(north, "A-01", at("2026-11-01T09:00:00"));
    const a02 = await lift(north, "A-02", at("2026-11-01T09:00:01"));
    const base = { actor: { type: "admin", adminId: 1 } as const, actorRole: "system_admin" as const, channel: "platform" as const };
    for (let i = 0; i < AUDIT_LOG_PAGE_SIZE + 5; i++) {
      await store.auditLog.append({ ...base, occurredAt: new Date(Date.UTC(2026, 11, 1, 0, i)), action: "lift.maintenance_ended", target: { type: "lift", id: a01.id }, summary: {} });
    }
    await store.auditLog.append({ ...base, occurredAt: at("2026-12-02T08:00:00"), action: "lift.maintenance_ended", target: { type: "lift", id: a02.id }, summary: {} });

    const query: AuditLogQuery = { from: "2026-12-01", liftId: a01.id };
    const page = await rules.queries.auditLogPage(query);
    const exported = ok(await rules.commands.exportAuditLog(admin(), query));

    expect(page.truncated).toBe(true);
    expect(exported).toHaveLength(AUDIT_LOG_PAGE_SIZE + 5);
    // 前面和畫面上的一頁完全相同
    expect(exported.slice(0, AUDIT_LOG_PAGE_SIZE).map((r) => r.entry.id)).toEqual(page.rows.map((r) => r.entry.id));
    expect(lines(auditLogCsv(exported))).toHaveLength(1 + AUDIT_LOG_PAGE_SIZE + 5 + 1);
  });

  it("每次下載寫一筆「匯出操作紀錄」，記下篩選條件與筆數；出現在操作紀錄頁、可以篩選", async () => {
    const north = await site("北廠", at("2026-12-01T08:00:00"));
    const a01 = await lift(north, "A-01", at("2026-12-01T09:00:00"));
    const ming = await user("王小明", at("2026-12-01T10:00:00"));
    const boss = await user("陳主任", at("2026-12-01T10:00:01"), "manager");
    ok(await rules.commands.reserve(chat(ming, at("2026-12-10T08:00:00")), { liftId: a01.id, startDate: "2026-12-14" , endDate: "2026-12-14" }));

    const query: AuditLogQuery = { from: "2026-12-01", to: "2026-12-15", userId: ming.id, liftId: a01.id, siteId: north.id, action: "reservation.created", actorRole: "user", channel: "chat" };
    expect(ok(await rules.commands.exportAuditLog(platform(boss), query))).toHaveLength(1);
    // 格式不對的日期和畫面一樣忽略，不記進篩選條件
    expect(ok(await rules.commands.exportAuditLog(admin(at("2026-12-15T15:00:00")), { from: "abc" })).length).toBeGreaterThan(1);

    const [byAdmin, byBoss] = (await rules.queries.auditLogPage({ action: "audit_log.exported" })).rows;
    expect(byBoss).toMatchObject({
      actorName: "陳主任",
      actorRoleLabel: "管理者",
      channelLabel: "平台",
      actionLabel: "匯出操作紀錄",
      targetLabel: "操作紀錄",
      detail: "篩選：日期 2026-12-01～2026-12-15、使用者 王小明、自走車 北廠 SN-北廠-A-01、廠區 北廠、動作 預約、角色 使用者、管道 聊天室；共 1 筆",
    });
    expect(byBoss.entry.summary).toEqual({
      filter: { from: "2026-12-01", to: "2026-12-15", userId: ming.id, liftId: a01.id, siteId: north.id, action: "reservation.created", actorRole: "user", channel: "chat" },
      count: 1,
    });
    expect(byAdmin.detail).toMatch(/^篩選：全部；共 \d+ 筆$/);

    // 可以依操作者篩選；不屬於篩選條件裡的自走車、廠區、使用者
    expect((await rules.queries.auditLogPage({ userId: boss.id, action: "audit_log.exported" })).rows).toHaveLength(1);
    expect((await rules.queries.auditLogPage({ liftId: a01.id, action: "audit_log.exported" })).rows).toHaveLength(0);
    expect((await rules.queries.auditLogPage({ siteId: north.id, action: "audit_log.exported" })).rows).toHaveLength(0);
    expect((await rules.queries.auditLogPage({ userId: ming.id, action: "audit_log.exported" })).rows).toHaveLength(0);
    expect((await rules.queries.liftTimeline(a01.id, { now })).rows.map((r) => r.actionLabel)).not.toContain("匯出操作紀錄");
  });

  it("使用者角色不能下載，聊天室也不行；被擋下時不寫紀錄", async () => {
    const ming = await user("王小明");
    const boss = await user("陳主任", now, "manager");
    const before = await store.auditLog.list();

    for (const ctx of [platform(ming), chat(boss)]) {
      const result = await rules.commands.exportAuditLog(ctx, {});
      expect(result).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    expect(await store.auditLog.list()).toEqual(before);
  });
});
