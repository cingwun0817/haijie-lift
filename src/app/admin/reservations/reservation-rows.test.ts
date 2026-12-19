// 預約管理頁和車況表的畫面資料：列表的一列、處理後拆出來的各段、補登失敗時的說明、連帶取消的日子（#74）。
import { describe, expect, it } from "vitest";
import type { Lift, Reservation, ReservationListItem, Site } from "@/reservation/types";
import { cancelledDaysItems, reservationRow, reserveErrorView, segmentsOf } from "./reservation-rows";

const north: Site = { id: 1, name: "北廠", status: "active" };
const south: Site = { id: 2, name: "南廠", status: "active" };
const lift3: Lift = { id: 3, siteId: north.id, serialNumber: "SN-3", code: "3", name: "三號車", note: "", status: "available" };
const lift5: Lift = { id: 5, siteId: south.id, serialNumber: "SN-5", code: "5", name: "五號車", note: "", status: "available" };

function reservation(patch: Partial<Reservation>): Reservation {
  return {
    id: 1,
    startDate: "2026-12-20",
    endDate: "2026-12-25",
    liftId: lift3.id,
    siteId: north.id,
    liftCode: "3",
    liftSerialNumber: "SN-3",
    userId: 7,
    status: "active",
    activeRange: { from: "2026-12-20", to: "2026-12-25" },
    activeDays: 6,
    endedEarly: false,
    createdAt: new Date("2026-12-15T02:00:00Z"),
    createdBy: { type: "admin", adminId: 1 },
    note: "",
    splitFromId: null,
    cancelledAt: null,
    cancelledBy: null,
    ...patch,
  };
}

function item(r: Reservation, lift = lift3, site = north): ReservationListItem {
  return { reservation: r, lift, site, userName: "王小明", createdByName: "系統管理員", cancelledByName: r.status === "cancelled" ? "陳經理" : null };
}

describe("預約列表的一列", () => {
  it("一段預約一列：日期範圍、有效的日子和有效天數、當時的廠區和車號、備註", () => {
    const row = reservationRow(item(reservation({ note: "早上到", activeRange: { from: "2026-12-20", to: "2026-12-23" }, activeDays: 4 })));

    expect(row).toEqual(
      expect.objectContaining({
        id: 1,
        date: "2026-12-20",
        endDate: "2026-12-25",
        activeFrom: "2026-12-20",
        activeTo: "2026-12-23",
        activeDays: 4,
        liftLabel: "北廠 3",
        liftCode: "3",
        liftSerialNumber: "SN-3",
        liftName: "三號車",
        userId: 7,
        userName: "王小明",
        note: "早上到",
        status: "active",
        statusLabel: "有效",
        statusColor: "blue",
      }),
    );
  });

  it("車號和出廠序號是預約記下的：之後這台車換廠區、清空或改了車號，列表仍然顯示當時的", () => {
    const moved: Lift = { ...lift3, siteId: south.id, code: null };
    const row = reservationRow(item(reservation({ liftCode: "3", liftSerialNumber: "TEMP-3" }), moved, north));

    expect(row).toEqual(expect.objectContaining({ liftLabel: "北廠 3", liftCode: "3", liftSerialNumber: "TEMP-3" }));
  });

  it("狀態：有效、提早結束、已取消；每一天都取消時算已取消，即使之前提早結束過", () => {
    expect(reservationRow(item(reservation({}))).statusLabel).toBe("有效");
    expect(reservationRow(item(reservation({ endedEarly: true, activeDays: 2 })))).toEqual(
      expect.objectContaining({ status: "ended_early", statusLabel: "提早結束", statusColor: "orange" }),
    );
    const cancelled = reservation({ status: "cancelled", activeRange: null, activeDays: 0, endedEarly: true });
    expect(reservationRow(item(cancelled))).toEqual(
      expect.objectContaining({ status: "cancelled", statusLabel: "已取消", activeFrom: null, activeTo: null, activeDays: 0, cancelledByName: "陳經理" }),
    );
  });
});

describe("處理後拆出來的各段", () => {
  it("只列出這次處理到的預約裡還有效的段，依開始日排序；跨廠區的那段顯示新廠區", () => {
    const head = item(reservation({ id: 1, endDate: "2026-12-21", activeRange: { from: "2026-12-20", to: "2026-12-21" }, activeDays: 2 }));
    const middle = item(
      reservation({ id: 9, startDate: "2026-12-22", endDate: "2026-12-23", activeRange: { from: "2026-12-22", to: "2026-12-23" }, activeDays: 2, liftId: lift5.id, siteId: south.id, liftCode: "5", liftSerialNumber: "SN-5", splitFromId: 1 }),
      lift5,
      south,
    );
    const tail = item(reservation({ id: 10, startDate: "2026-12-24", activeRange: { from: "2026-12-24", to: "2026-12-25" }, activeDays: 2, splitFromId: 1 }));
    const other = item(reservation({ id: 4, startDate: "2026-12-01", endDate: "2026-12-01", activeRange: { from: "2026-12-01", to: "2026-12-01" }, activeDays: 1 }));
    const gone = item(reservation({ id: 11, status: "cancelled", activeRange: null, activeDays: 0 }));

    const segments = segmentsOf([tail, other, middle, gone, head], [1, 9, 10, 11]);

    expect(segments.map((s) => [s.id, s.activeFrom, s.activeTo, s.liftLabel])).toEqual([
      [1, "2026-12-20", "2026-12-21", "北廠 3"],
      [9, "2026-12-22", "2026-12-23", "南廠 5"],
      [10, "2026-12-24", "2026-12-25", "北廠 3"],
    ]);
  });
});

describe("補登失敗時的說明", () => {
  it("有一天卡住：原因放在日期欄位，另外列出卡住的日期", () => {
    const view = reserveErrorView({
      code: "lift_taken",
      message: "自走車 北廠 3 在 12/22（二）已被李小華預約，請改選別台或換日期",
      blockedDates: ["2026-12-22", "2026-12-23", "2026-12-25"],
    });

    expect(view).toEqual({
      field: "dates",
      message: "自走車 北廠 3 在 12/22（二）已被李小華預約，請改選別台或換日期",
      blockedDates: "12/22（二）–12/23（三）、12/25（五）",
    });
  });

  it("使用者在那幾天已經預約了別台：也放在日期欄位並列出卡住的日期", () => {
    expect(
      reserveErrorView({ code: "user_has_reservation", message: "王小明在 12/20（日）已經預約了別台自走車，一天只能預約一台", blockedDates: ["2026-12-20"] }),
    ).toEqual(expect.objectContaining({ field: "dates", blockedDates: "12/20（日）" }));
  });

  it("超過 14 天、日期不對：放在日期欄位，沒有卡住的日期", () => {
    expect(reserveErrorView({ code: "date_out_of_range", message: "一次最多預約 14 天" })).toEqual({
      field: "dates",
      message: "一次最多預約 14 天",
      blockedDates: null,
    });
    expect(reserveErrorView({ code: "invalid_input", message: "結束日不能早於開始日" }).field).toBe("dates");
  });

  it("使用者未啟用放在使用者欄位；自走車不能預約放在自走車欄位；其他錯誤不對應欄位", () => {
    expect(reserveErrorView({ code: "user_not_active", message: "王小明已停用，不能預約" }).field).toBe("userId");
    expect(reserveErrorView({ code: "lift_unavailable", message: "維修中" }).field).toBe("liftId");
    expect(reserveErrorView({ code: "forbidden", message: "沒有權限" })).toEqual({ field: null, message: "沒有權限", blockedDates: null });
  });
});

describe("連帶取消的預約", () => {
  const lookups = { sites: [north, south] };

  it("每筆列出預約人、預約當時的廠區和車號（換廠區清空車號以後也是），以及被取消的是哪幾天（不是整段的日期範圍）", () => {
    const r = { ...reservation({ startDate: "2026-12-10", endDate: "2026-12-20" }), userName: "王小明", userPhone: null, userTrade: null };

    expect(cancelledDaysItems([{ reservation: r, days: { from: "2026-12-15", to: "2026-12-20" } }], lookups)).toEqual([
      { id: 1, date: "2026-12-15", endDate: "2026-12-20", userName: "王小明", liftLabel: "北廠 3" },
    ]);
  });

  it("停用使用者：預約上沒有名字時用被停用的人的名字；他在不同車上的預約各自寫出車號", () => {
    const items = cancelledDaysItems(
      [
        { reservation: reservation({ id: 2 }), days: { from: "2026-12-15", to: "2026-12-15" } },
        { reservation: reservation({ id: 3, liftId: lift5.id, siteId: south.id, liftCode: "5", liftSerialNumber: "SN-5" }), days: { from: "2026-12-18", to: "2026-12-19" } },
      ],
      { ...lookups, userName: "李小華" },
    );

    expect(items).toEqual([
      { id: 2, date: "2026-12-15", endDate: "2026-12-15", userName: "李小華", liftLabel: "北廠 3" },
      { id: 3, date: "2026-12-18", endDate: "2026-12-19", userName: "李小華", liftLabel: "南廠 5" },
    ]);
  });
});
