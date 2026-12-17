import { describe, expect, it } from "vitest";
import { describeAuditEntry, type AuditLookups } from "./audit-view";
import type { AuditEntry } from "./types";

const lookups: AuditLookups = {
  users: new Map([
    [3, { name: "王小明" }],
    [4, { name: "陳主任" }],
  ]),
  lifts: new Map([[7, { code: "A-01", name: "一號車", siteId: 2 }]]),
  sites: new Map([
    [1, { name: "北廠" }],
    [2, { name: "南區廠" }],
  ]),
};

function entry(partial: Partial<AuditEntry> & Pick<AuditEntry, "action" | "target" | "summary">): AuditEntry {
  return {
    id: 1,
    occurredAt: new Date("2026-12-13T01:00:00.000Z"),
    actor: { type: "user", userId: 4 },
    actorRole: "manager",
    channel: "platform",
    ...partial,
  };
}

const describe1 = (e: Parameters<typeof entry>[0]) => describeAuditEntry(entry(e), lookups);

describe("操作紀錄的顯示", () => {
  it("操作者：使用者顯示目前的名字，系統管理員顯示「系統管理員」；附上當時的角色和管道", () => {
    const byManager = describe1({ action: "site.enabled", target: { type: "site", id: 1 }, summary: { name: "北廠" } });
    expect(byManager).toMatchObject({ actorName: "陳主任", actorRoleLabel: "管理者", channelLabel: "平台", actionLabel: "啟用廠區" });

    const byAdmin = describe1({
      actor: { type: "admin", adminId: 1 },
      actorRole: "system_admin",
      action: "site.enabled",
      target: { type: "site", id: 1 },
      summary: {},
    });
    expect(byAdmin).toMatchObject({ actorName: "系統管理員", actorRoleLabel: "系統管理員" });

    const unknown = describe1({ actor: { type: "user", userId: 99 }, actorRole: "user", channel: "chat", action: "site.enabled", target: { type: "site", id: 1 }, summary: {} });
    expect(unknown).toMatchObject({ actorName: "使用者 #99", actorRoleLabel: "使用者", channelLabel: "聊天室" });
  });

  it("對象：自走車、廠區、使用者用目前的名字；預約和報修用當時的廠區", () => {
    expect(describe1({ action: "lift.updated", target: { type: "lift", id: 7 }, summary: {} }).targetLabel).toBe("自走車 南區廠 A-01");
    expect(describe1({ action: "site.updated", target: { type: "site", id: 2 }, summary: {} }).targetLabel).toBe("廠區 南區廠");
    expect(describe1({ action: "user.activated", target: { type: "user", id: 3 }, summary: {} }).targetLabel).toBe("使用者 王小明");
    const reservation = { date: "2026-12-14", liftId: 7, liftCode: "A-01", siteId: 1, siteName: "北廠", userId: 3, userName: "舊名字" };
    expect(describe1({ action: "reservation.created", target: { type: "reservation", id: 20 }, summary: reservation }).targetLabel).toBe(
      "預約 2026-12-14 北廠 A-01（王小明）",
    );
    expect(
      describe1({ action: "repair.reported", target: { type: "repair", id: 5 }, summary: { liftId: 7, siteId: 1, description: "異音" } }),
    ).toMatchObject({ targetLabel: "報修 北廠 A-01", detail: "故障描述：異音" });
    // 找不到目前的資料時，用紀錄當時的摘要
    expect(describe1({ action: "lift.created", target: { type: "lift", id: 99 }, summary: { siteId: 5, siteName: "舊廠", code: "Z-9", name: "九號車" } })).toMatchObject({
      targetLabel: "自走車 舊廠 Z-9",
      detail: "名稱：九號車",
    });
  });

  it("內容：變更前後、連帶取消的筆數、取消原因、換廠區、角色", () => {
    expect(
      describe1({ action: "lift.updated", target: { type: "lift", id: 7 }, summary: { before: { name: "一號車", note: "" }, after: { name: "一號車", note: "左輪鬆" } } }).detail,
    ).toBe("備註：（空白） → 左輪鬆");
    expect(
      describe1({ action: "user.updated", target: { type: "user", id: 3 }, summary: { before: { name: "小明", trade: null }, after: { name: "王小明", trade: "putty" } } }).detail,
    ).toBe("名字：小明 → 王小明；工種：（未填） → 批土");
    expect(
      describe1({ action: "user.updated", target: { type: "user", id: 3 }, summary: { before: { trade: "putty" }, after: { trade: "public_works" } } }).detail,
    ).toBe("工種：批土 → 工務");
    expect(describe1({ action: "user.registered", target: { type: "user", id: 3 }, summary: { name: "王小明", trade: "public_works" } }).detail).toBe("工種：工務");
    expect(
      describe1({ action: "lift.maintenance_started", target: { type: "lift", id: 7 }, summary: { cancelledReservationIds: [1, 2] } }).detail,
    ).toBe("連帶取消 2 筆預約");
    expect(describe1({ action: "lift.maintenance_ended", target: { type: "lift", id: 7 }, summary: { cancelledReservationIds: [] } }).detail).toBe("");
    expect(
      describe1({ action: "reservation.cancelled", target: { type: "reservation", id: 20 }, summary: { siteId: 1, liftId: 7, userId: 3, date: "2026-12-14", reason: "lift.retired" } }).detail,
    ).toBe("原因：自走車除役");
    expect(
      describe1({ action: "lift.moved", target: { type: "lift", id: 7 }, summary: { code: "A-01", before: { siteId: 1, siteName: "北廠" }, after: { siteId: 2, siteName: "南廠" } } }).detail,
    ).toBe("廠區：北廠 → 南區廠");
    expect(describe1({ action: "user.role_changed", target: { type: "user", id: 3 }, summary: { before: "user", after: "manager" } }).detail).toBe(
      "角色：使用者 → 管理者",
    );
    expect(describe1({ action: "repair.resolved", target: { type: "repair", id: 5 }, summary: { siteId: 1, liftId: 7, resolution: "" } }).detail).toBe("");
  });

  it("改派：對象是改派後的預約，內容寫出原本和新的自走車", () => {
    const view = describe1({
      action: "reservation.reassigned",
      target: { type: "reservation", id: 20 },
      summary: {
        date: "2026-12-14",
        liftId: 9,
        liftCode: "C-01",
        siteId: 1,
        siteName: "北廠",
        userId: 3,
        userName: "王小明",
        before: { liftId: 7, liftCode: "A-01", siteId: 2, siteName: "南廠" },
        after: { liftId: 9, liftCode: "C-01", siteId: 1, siteName: "北廠" },
      },
    });

    expect(view).toMatchObject({
      actionLabel: "改派預約",
      targetLabel: "預約 2026-12-14 北廠 C-01（王小明）",
      detail: "自走車：南區廠 A-01 → 北廠 C-01",
    });
  });
});
