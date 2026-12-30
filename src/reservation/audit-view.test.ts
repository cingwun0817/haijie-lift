import { describe, expect, it } from "vitest";
import { describeAuditEntry, type AuditLookups } from "./audit-view";
import { AUDIT_ACTIONS, isAuditAction, type AuditEntry } from "./types";

const lookups: AuditLookups = {
  users: new Map([
    [3, { name: "王小明" }],
    [4, { name: "陳主任" }],
  ]),
  lifts: new Map([
    [7, { code: "A-01", serialNumber: "19827", name: "一號車", siteId: 2 }],
    [8, { code: "5", serialNumber: "20311", name: "八號車", siteId: 2 }],
    [9, { code: "C-01", serialNumber: "30001", name: "九號車", siteId: 1 }],
  ]),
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
  it("預約和報修的紀錄以當時的廠區＋車子現在的出廠序號稱呼；車號欄是當時的，之後換廠區、換車號不影響", () => {
    const summary = { startDate: "2026-12-01", endDate: "2026-12-02", liftId: 7, liftCode: "3", liftSerialNumber: "19827", siteId: 1, siteName: "北廠", userId: 3 };
    expect(describe1({ action: "reservation.created", target: { type: "reservation", id: 20 }, summary })).toMatchObject({
      targetLabel: "預約 2026-12-01 – 2026-12-02 北廠 19827（王小明）",
      siteName: "北廠",
      liftCode: "3",
      liftSerialNumber: "19827",
    });
    expect(
      describe1({ action: "repair.reported", target: { type: "repair", id: 5 }, summary: { liftId: 7, liftCode: "3", liftSerialNumber: "19827", siteId: 1 } }),
    ).toMatchObject({ targetLabel: "報修 北廠 19827", liftCode: "3", liftSerialNumber: "19827" });
  });

  it("修正過出廠序號的車：舊的紀錄（記下的是 TEMP- 或舊序號）也顯示車子現在的出廠序號", () => {
    const summary = { startDate: "2026-12-01", endDate: "2026-12-02", liftId: 7, liftCode: "3", liftSerialNumber: "TEMP-7", siteId: 1, siteName: "北廠", userId: 3 };
    expect(describe1({ action: "reservation.created", target: { type: "reservation", id: 20 }, summary })).toMatchObject({
      targetLabel: "預約 2026-12-01 – 2026-12-02 北廠 19827（王小明）",
      liftSerialNumber: "19827",
    });
    expect(
      describe1({ action: "lift.created", target: { type: "lift", id: 7 }, summary: { siteId: 1, siteName: "北廠", serialNumber: "TEMP-7", code: null, name: "一號車" } }),
    ).toMatchObject({ targetLabel: "自走車 北廠 19827", liftSerialNumber: "19827" });
    // 沒有記出廠序號的舊紀錄一樣用現在的
    expect(describe1({ action: "reservation.created", target: { type: "reservation", id: 21 }, summary: { ...summary, liftSerialNumber: undefined } })).toMatchObject({
      liftSerialNumber: "19827",
    });
  });

  it("自走車的紀錄以當時的廠區＋出廠序號稱呼；車號欄是當時的，沒有車號時空著；改車號的內容仍寫車號", () => {
    expect(
      describe1({ action: "lift.created", target: { type: "lift", id: 7 }, summary: { siteId: 1, siteName: "北廠", serialNumber: "19827", code: null, name: "一號車" } }),
    ).toMatchObject({ targetLabel: "自走車 北廠 19827", siteName: "北廠", liftCode: "", liftSerialNumber: "19827" });
    expect(
      describe1({ action: "lift.updated", target: { type: "lift", id: 7 }, summary: { siteId: 1, code: "B-09", serialNumber: "19827", before: { code: null }, after: { code: "B-09" } } }),
    ).toMatchObject({ targetLabel: "自走車 北廠 19827", liftCode: "B-09", detail: "車號：進場檢查中 → B-09" });
    expect(
      describe1({
        action: "lift.updated",
        target: { type: "lift", id: 7 },
        summary: { siteId: 2, code: "A-01", serialNumber: "19827", before: { serialNumber: "TEMP-7" }, after: { serialNumber: "19827" } },
      }).detail,
    ).toBe("出廠序號：TEMP-7 → 19827");
  });

  it("換廠區：對象是換過去的廠區＋出廠序號，內容仍寫出廠區和車號的變化、連帶取消的筆數", () => {
    const moved = describe1({
      action: "lift.moved",
      target: { type: "lift", id: 7 },
      summary: {
        serialNumber: "19827",
        before: { siteId: 1, siteName: "北廠", code: "A-01" },
        after: { siteId: 2, siteName: "南區廠", code: null },
        cancelledReservationIds: [4, 5],
      },
    });
    expect(moved).toMatchObject({
      targetLabel: "自走車 南區廠 19827",
      liftCode: "",
      liftSerialNumber: "19827",
      detail: "廠區：北廠 → 南區廠；車號：A-01 → 進場檢查中；連帶取消 2 筆預約",
    });
    const cancelled = describe1({
      action: "reservation.cancelled",
      target: { type: "reservation", id: 4 },
      summary: { startDate: "2026-12-20", endDate: "2026-12-20", liftId: 7, liftCode: "A-01", siteId: 1, userId: 3, reason: "lift.moved" },
    });
    expect(cancelled.detail).toBe("原因：自走車換廠區");
  });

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

  it("對象：自走車、廠區、使用者用目前的名字；預約、報修和未充電違規用當時的廠區＋車子現在的出廠序號", () => {
    expect(describe1({ action: "lift.updated", target: { type: "lift", id: 7 }, summary: {} }).targetLabel).toBe("自走車 南區廠 19827");
    expect(describe1({ action: "site.updated", target: { type: "site", id: 2 }, summary: {} }).targetLabel).toBe("廠區 南區廠");
    expect(describe1({ action: "user.activated", target: { type: "user", id: 3 }, summary: {} }).targetLabel).toBe("使用者 王小明");
    const reservation = { date: "2026-12-14", liftId: 7, liftCode: "A-01", siteId: 1, siteName: "北廠", userId: 3, userName: "舊名字" };
    expect(describe1({ action: "reservation.created", target: { type: "reservation", id: 20 }, summary: reservation }).targetLabel).toBe(
      "預約 2026-12-14 北廠 19827（王小明）",
    );
    expect(
      describe1({ action: "repair.reported", target: { type: "repair", id: 5 }, summary: { liftId: 7, siteId: 1, description: "異音" } }),
    ).toMatchObject({ targetLabel: "報修 北廠 19827", detail: "故障描述：異音" });
    expect(
      describe1({
        action: "uncharged.reported",
        target: { type: "uncharged_violation", id: 6 },
        summary: { liftId: 7, liftCode: "A-01", liftSerialNumber: "19827", siteId: 1, siteName: "北廠", usageDate: "2026-12-19", userId: 3, userName: "舊名字" },
      }),
    ).toMatchObject({ targetLabel: "未充電違規 2026-12-19 北廠 19827（王小明）", detail: "使用日：2026-12-19", subjectName: "王小明", liftCode: "A-01", liftSerialNumber: "19827" });
    expect(
      describe1({
        action: "uncharged.revoked",
        target: { type: "uncharged_violation", id: 6 },
        summary: { liftId: 7, liftCode: "A-01", siteId: 1, siteName: "北廠", usageDate: "2026-12-19", userId: 3, userName: "舊名字", reason: "記錯車了" },
      }),
    ).toMatchObject({ targetLabel: "未充電違規 2026-12-19 北廠 19827（王小明）", detail: "使用日：2026-12-19；撤銷原因：記錯車了", subjectName: "王小明" });
    expect(
      describe1({
        action: "uncharged.fine_received",
        target: { type: "uncharged_fine", id: 2 },
        summary: { userId: 3, userName: "舊名字", month: "2026-12", monthCount: 3, note: "現金" },
      }),
    ).toMatchObject({ actionLabel: "標記罰款收訖", targetLabel: "罰款收訖 2026-12（王小明）", detail: "當時次數：3 次；備註：現金", subjectName: "王小明" });
    expect(
      describe1({
        action: "uncharged.fine_cancelled",
        target: { type: "uncharged_fine", id: 2 },
        summary: { userId: 3, userName: "舊名字", month: "2026-12", note: "", reason: "按錯人了" },
      }),
    ).toMatchObject({ actionLabel: "取消罰款收訖", targetLabel: "罰款收訖 2026-12（王小明）", detail: "取消原因：按錯人了" });
    // 找不到目前的資料時，用紀錄當時的摘要
    expect(
      describe1({ action: "lift.created", target: { type: "lift", id: 99 }, summary: { siteId: 5, siteName: "舊廠", serialNumber: "40001", code: "Z-9", name: "九號車" } }),
    ).toMatchObject({
      targetLabel: "自走車 舊廠 40001",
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

  it("改派：對象是改派後的預約，內容寫出原本和新的自走車（當時的廠區＋車子現在的出廠序號）", () => {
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
        before: { liftId: 7, liftCode: "A-01", liftSerialNumber: "TEMP-7", siteId: 2, siteName: "南廠" },
        after: { liftId: 9, liftCode: "C-01", liftSerialNumber: "30001", siteId: 1, siteName: "北廠" },
      },
    });

    expect(view).toMatchObject({
      actionLabel: "改派預約",
      targetLabel: "預約 2026-12-14 北廠 30001（王小明）",
      detail: "自走車：南區廠 19827 → 北廠 30001",
    });
  });
});

describe("一段日期的預約紀錄", () => {
  const range = { startDate: "2026-12-20", endDate: "2026-12-25", liftId: 7, liftCode: "A-01", siteId: 1, siteName: "北廠", userId: 3, userName: "王小明" };

  it("預約日期寫成日期範圍；只有一天時只寫那一天；舊的單日紀錄照樣顯示", () => {
    const created = describe1({ action: "reservation.created", target: { type: "reservation", id: 20 }, summary: { ...range, note: "" } });
    expect(created).toMatchObject({ reservationDate: "2026-12-20 – 2026-12-25", targetLabel: "預約 2026-12-20 – 2026-12-25 北廠 19827（王小明）" });

    const oneDay = describe1({ action: "reservation.created", target: { type: "reservation", id: 21 }, summary: { ...range, endDate: "2026-12-20" } });
    expect(oneDay.reservationDate).toBe("2026-12-20");

    const legacy = describe1({ action: "reservation.created", target: { type: "reservation", id: 22 }, summary: { date: "2026-12-14", liftId: 7, siteId: 1, userId: 3 } });
    expect(legacy.reservationDate).toBe("2026-12-14");
  });

  it("取消其中幾天時寫明是哪幾天和拆出來的預約；整段取消時不另外寫", () => {
    const partial = describe1({
      action: "reservation.cancelled",
      target: { type: "reservation", id: 20 },
      summary: { ...range, days: { from: "2026-12-22", to: "2026-12-23" }, splitReservationId: 31 },
    });
    expect(partial.detail).toBe("取消 2026-12-22 – 2026-12-23；拆出預約 #31");

    const whole = describe1({
      action: "reservation.cancelled",
      target: { type: "reservation", id: 20 },
      summary: { ...range, days: { from: "2026-12-20", to: "2026-12-25" } },
    });
    expect(whole.detail).toBe("");
  });

  it("提早結束寫明從哪一天起釋出；動作名稱是「提早結束」", () => {
    const ended = describe1({
      action: "reservation.ended_early",
      target: { type: "reservation", id: 20 },
      summary: { ...range, days: { from: "2026-12-23", to: "2026-12-25" }, lastDay: "2026-12-22" },
    });
    expect(ended).toMatchObject({ actionLabel: "提早結束", detail: "提早結束：2026-12-23 起釋出" });
  });

  it("改派其中幾天時寫明是哪幾天、原本和新的廠區與出廠序號", () => {
    const moved = describe1({
      action: "reservation.reassigned",
      target: { type: "reservation", id: 20 },
      summary: {
        ...range,
        days: { from: "2026-12-22", to: "2026-12-23" },
        before: { liftId: 7, liftCode: "A-01", siteId: 1, siteName: "北廠" },
        after: { liftId: 8, liftCode: "5", siteId: 2, siteName: "南區廠" },
        reassignedReservationId: 31,
        splitReservationId: 32,
      },
    });
    expect(moved.detail).toBe("改派 2026-12-22 – 2026-12-23：北廠 19827 → 南區廠 20311；拆出預約 #31、#32");
  });
});

describe("匯出操作紀錄的紀錄", () => {
  it("篩選的自走車以現在的廠區＋出廠序號稱呼", () => {
    const view = describe1({ action: "audit_log.exported", target: { type: "audit_log", id: 0 }, summary: { filter: { liftId: 7 }, count: 12 } });
    expect(view.detail).toBe("篩選：自走車 南區廠 19827；共 12 筆");
  });
});

describe("操作紀錄篩選選單", () => {
  it("可以選「提早結束」：選單列出這個動作，網址參數也認得", () => {
    expect(AUDIT_ACTIONS).toContain("reservation.ended_early");
    expect(isAuditAction("reservation.ended_early")).toBe(true);
  });
});
