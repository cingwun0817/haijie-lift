// 預約管理頁和車況表的畫面資料：列表的一列（含建立時間，#103）、欄位排序、處理後拆出來的各段、處理後（取消、改派、補登）的段不在列表範圍時的篩選條件（#127、#128）、補登失敗時的說明、補登時日期選擇器不能點的日子（#140）、連帶取消的日子（#74）、手機卡片（#141）、取消／改派預設的日子和過去的日子（#151）、LINE 通知的說明和結果（#170、#171）、補登前的說明和補登後的完成畫面（#203）、自走車異動的發送結果（#172）、狀態下方的小字（#175）、網址參數和篩選條件的互轉（#186）。
import { describe, expect, it } from "vitest";
import type { Lift, Reassignment, Reservation, ReservationListItem, Site } from "@/reservation/types";
import { activeRangeNote, cancelledDaysItems, cardOrder, compareByCreatedAt, isReserveDateDisabled, compareByDateRange, defaultManageDays, EMPTY_RESERVATION_FILTER, failedNotificationText, lineNotificationLabel, manageTarget, isReservationFiltered, notificationNotice, notificationOutcome, notificationResultView, pastDays, reassignmentLabel, reservationFilterFromParams, reservationFilterQuery, reservationRow, reserveDoneView, reserveErrorView, reserveNotice, reserveOtherEnd, revealFilter, segmentsOf, statusByline, type ReservationFilterValues, type ReservationRow, withNotificationResults } from "./reservation-rows";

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
  return { reservation: r, lift, site, userName: "王小明", origin: "created", createdByName: "系統管理員", cancelledByName: r.status === "cancelled" ? "陳經理" : null, lastNotification: null, reassignments: { moved: [], movedOut: [] } };
}

/** 台灣時間的今天 */
const TODAY = "2026-12-20";
const rowOf = (i: ReservationListItem) => reservationRow(i, TODAY);

describe("預約列表的一列", () => {
  it("一段預約一列：日期範圍、有效的日子和有效天數、當時的廠區＋車子現在的出廠序號、當時的車號、備註", () => {
    const row = rowOf(item(reservation({ note: "早上到", activeRange: { from: "2026-12-20", to: "2026-12-23" }, activeDays: 4 })));

    expect(row).toEqual(
      expect.objectContaining({
        id: 1,
        date: "2026-12-20",
        endDate: "2026-12-25",
        activeFrom: "2026-12-20",
        activeTo: "2026-12-23",
        activeDays: 4,
        liftLabel: "北廠 SN-3",
        liftCode: "3",
        liftDetail: "3　三號車",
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

  it("廠區和車號是預約記下的：之後這台車換廠區、清空或改了車號，列表仍然顯示當時的", () => {
    const moved: Lift = { ...lift3, siteId: south.id, code: null };
    const row = rowOf(item(reservation({ liftCode: "3" }), moved, north));

    expect(row).toEqual(expect.objectContaining({ liftLabel: "北廠 SN-3", liftCode: "3", liftDetail: "3　三號車" }));
  });

  it("出廠序號是車子現在的：修正過序號的車，舊預約也顯示新的序號，不出現預約記下的 TEMP-（#266）", () => {
    const corrected: Lift = { ...lift3, serialNumber: "19827" };
    const row = rowOf(item(reservation({ liftSerialNumber: "TEMP-3" }), corrected, north));

    expect(row.liftLabel).toBe("北廠 19827");
    expect(JSON.stringify(row)).not.toContain("TEMP-");
  });

  it("狀態：有效、提早結束、已取消；每一天都取消時算已取消，即使之前提早結束過", () => {
    expect(rowOf(item(reservation({}))).statusLabel).toBe("有效");
    expect(rowOf(item(reservation({ endedEarly: true, activeDays: 2 })))).toEqual(
      expect.objectContaining({ status: "ended_early", statusLabel: "提早結束", statusColor: "orange" }),
    );
    const cancelled = reservation({ status: "cancelled", activeRange: null, activeDays: 0, endedEarly: true });
    expect(rowOf(item(cancelled))).toEqual(
      expect.objectContaining({ status: "cancelled", statusLabel: "已取消", activeFrom: null, activeTo: null, activeDays: 0, cancelledByName: "陳經理" }),
    );
  });
});

describe("狀態下方的小字", () => {
  const byline = (patch: Partial<ReservationListItem>, r = reservation({})) => statusByline(rowOf({ ...item(r), createdByName: "陳經理", ...patch }));

  it("依來源寫由誰建立、改派、拆出", () => {
    expect(byline({ origin: "created" })).toBe("由 陳經理 建立");
    expect(byline({ origin: "reassigned" })).toBe("由 陳經理 改派");
    expect(byline({ origin: "split" })).toBe("由 陳經理 拆出");
  });

  it("已取消的不管來源都寫由誰取消", () => {
    const cancelled = reservation({ status: "cancelled", activeRange: null, activeDays: 0 });
    for (const origin of ["created", "reassigned", "split"] as const) {
      expect(byline({ origin, cancelledByName: "林經理" }, cancelled)).toBe("由 林經理 取消");
    }
  });
});

describe("建立時間", () => {
  it("一列帶有建立時間：排序用的原始時間，和台灣時間 MM/DD HH:mm 的顯示文字", () => {
    const r = rowOf(item(reservation({ createdAt: new Date("2026-12-15T02:05:00Z") })));

    expect(r.createdAt).toBe("2026-12-15T02:05:00.000Z");
    expect(r.createdAtLabel).toBe("12/15 10:05");
  });

  it("UTC 16:00 以後算台灣的隔天", () => {
    expect(rowOf(item(reservation({ createdAt: new Date("2026-12-14T15:59:00Z") }))).createdAtLabel).toBe("12/14 23:59");
    expect(rowOf(item(reservation({ createdAt: new Date("2026-12-14T16:00:00Z") }))).createdAtLabel).toBe("12/15 00:00");
  });

  it("不是今年建立的加上年份；今年以台灣時間的今天判斷", () => {
    expect(rowOf(item(reservation({ createdAt: new Date("2025-12-31T15:10:00Z") }))).createdAtLabel).toBe("2025/12/31 23:10");
    // UTC 還是 2025 年，台灣已經是 2026 年
    expect(rowOf(item(reservation({ createdAt: new Date("2025-12-31T16:30:00Z") }))).createdAtLabel).toBe("01/01 00:30");
    // 台灣的今天是 2027-01-01 時，2026 年底建立的就要加年份
    expect(reservationRow(item(reservation({ createdAt: new Date("2026-12-31T15:10:00Z") })), "2027-01-01").createdAtLabel).toBe("2026/12/31 23:10");
  });
});

describe("欄位排序", () => {
  const at = (id: number, startDate: string, createdAt: string): ReservationRow =>
    rowOf(item(reservation({ id, startDate, endDate: startDate, createdAt: new Date(createdAt) })));

  it("日期範圍依開始日由早到晚排，開始日相同時依預約編號", () => {
    const rows = [at(3, "2026-12-22", "2026-12-01T00:00:00Z"), at(2, "2026-12-20", "2026-12-03T00:00:00Z"), at(1, "2026-12-22", "2026-12-02T00:00:00Z")];

    expect([...rows].sort(compareByDateRange).map((r) => r.id)).toEqual([2, 1, 3]);
  });

  it("建立時間由早到晚排，建立時間相同時依預約編號", () => {
    const rows = [at(3, "2026-12-20", "2026-12-02T00:00:00Z"), at(2, "2026-12-25", "2026-12-02T00:00:00Z"), at(1, "2026-12-21", "2026-12-05T00:00:00Z")];

    expect([...rows].sort(compareByCreatedAt).map((r) => r.id)).toEqual([2, 3, 1]);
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

    const segments = segmentsOf([tail, other, middle, gone, head], [1, 9, 10, 11], TODAY);

    expect(segments.map((s) => [s.id, s.activeFrom, s.activeTo, s.liftLabel])).toEqual([
      [1, "2026-12-20", "2026-12-21", "北廠 SN-3"],
      [9, "2026-12-22", "2026-12-23", "南廠 SN-5"],
      [10, "2026-12-24", "2026-12-25", "北廠 SN-3"],
    ]);
  });
});

describe("處理後的段不在目前的列表範圍內", () => {
  /** 一段預約：start～end 是整段（含已取消的日子），activeFrom～activeTo 是有效的日子（沒給時和整段相同） */
  const seg = (id: number, start: string, end: string, patch: Partial<Reservation> = {}, lift = lift3, site = north): ReservationRow =>
    rowOf(item(reservation({ id, startDate: start, endDate: end, activeRange: { from: start, to: end }, liftId: lift.id, siteId: site.id, ...patch }), lift, site));
  /** 預設的列表範圍：12-20 到 01-03，其他不限 */
  const filter = (patch: Partial<ReservationFilterValues> = {}): ReservationFilterValues => ({
    from: "2026-12-20",
    to: "2027-01-03",
    site: null,
    lift: null,
    user: null,
    ...patch,
  });

  it("每一段都看得到時回傳 null（不提示）", () => {
    expect(revealFilter(filter(), [seg(1, "2026-12-20", "2026-12-21"), seg(2, "2027-01-03", "2027-01-05")])).toBeNull();
  });

  it("改派昨天：新的那段在目前日期範圍之前，範圍往前擴大到涵蓋它，原本的範圍仍在裡面", () => {
    const moved = seg(15, "2026-12-19", "2026-12-19", { liftId: lift5.id, siteId: south.id }, lift5, south);
    const rest = seg(13, "2026-12-20", "2026-12-24", { activeRange: { from: "2026-12-20", to: "2026-12-21" } });

    expect(revealFilter(filter(), [moved, rest])).toEqual({ hidden: 1, filter: filter({ from: "2026-12-19" }) });
  });

  it("段在目前日期範圍之後：範圍往後擴大到涵蓋它", () => {
    expect(revealFilter(filter(), [seg(9, "2027-01-05", "2027-01-08")])).toEqual({ hidden: 1, filter: filter({ to: "2027-01-08" }) });
  });

  it("日期範圍的某一端不限：那一端維持不限，另一端照樣擴大", () => {
    expect(revealFilter(filter({ from: null }), [seg(9, "2027-01-05", "2027-01-08")])).toEqual({
      hidden: 1,
      filter: filter({ from: null, to: "2027-01-08" }),
    });
    expect(revealFilter(filter({ to: null }), [seg(15, "2026-12-10", "2026-12-12")])).toEqual({
      hidden: 1,
      filter: filter({ from: "2026-12-10", to: null }),
    });
  });

  it("多段分散在範圍前後：一個日期範圍涵蓋全部", () => {
    const segments = [seg(1, "2026-12-10", "2026-12-11"), seg(2, "2026-12-25", "2026-12-26"), seg(3, "2027-01-06", "2027-01-07")];

    expect(revealFilter(filter(), segments)).toEqual({ hidden: 2, filter: filter({ from: "2026-12-10", to: "2027-01-07" }) });
  });

  it("以整段的日期範圍（含已取消的日子）判斷重疊：有效的日子在範圍外、但整段和範圍重疊時算看得到", () => {
    // 有效的只有 12-18～12-19，12-20 起已取消；列表查詢以 12-18～12-22 判斷，所以列在 12-20 起的範圍裡
    const row = seg(13, "2026-12-18", "2026-12-22", { activeRange: { from: "2026-12-18", to: "2026-12-19" }, activeDays: 2, endedEarly: true });

    expect(revealFilter(filter(), [row])).toBeNull();
  });

  it("取消中間幾天拆成兩段、後段在範圍外：提示那一段", () => {
    const head = seg(1, "2026-12-28", "2027-01-03", { activeRange: { from: "2026-12-28", to: "2026-12-30" }, activeDays: 3 });
    const tail = seg(10, "2027-01-04", "2027-01-06", { splitFromId: 1 });

    expect(revealFilter(filter(), [head, tail])).toEqual({ hidden: 1, filter: filter({ to: "2027-01-06" }) });
  });

  it("沒有有效的段（例如整段取消）：不提示", () => {
    expect(revealFilter(filter(), [])).toBeNull();
    const gone = seg(1, "2026-12-01", "2026-12-03", { status: "cancelled", activeRange: null, activeDays: 0 });
    expect(revealFilter(filter(), [gone])).toBeNull();
  });

  it("車的篩選擋掉改派到新車的那段：清掉車的篩選，廠區沒擋到時保留", () => {
    const old = seg(1, "2026-12-20", "2026-12-21");
    const moved = seg(9, "2026-12-22", "2026-12-23", { liftId: 4 }, { ...lift3, id: 4, code: "4" });

    expect(revealFilter(filter({ site: north.id, lift: lift3.id }), [old, moved])).toEqual({
      hidden: 1,
      filter: filter({ site: north.id, lift: null }),
    });
  });

  it("廠區的篩選擋掉改派到別廠區的那段：清掉廠區（以預約記下的廠區為準）和車的篩選", () => {
    const old = seg(1, "2026-12-20", "2026-12-21");
    const moved = seg(9, "2026-12-22", "2026-12-23", { liftId: lift5.id, siteId: south.id }, lift5, south);

    expect(revealFilter(filter({ site: north.id, lift: lift3.id }), [old, moved])).toEqual({
      hidden: 1,
      filter: filter({ site: null, lift: null }),
    });
  });

  it("車、廠區都沒擋到時保留，只擴大日期範圍", () => {
    expect(revealFilter(filter({ site: north.id, lift: lift3.id }), [seg(15, "2026-12-19", "2026-12-19")])).toEqual({
      hidden: 1,
      filter: filter({ from: "2026-12-19", site: north.id, lift: lift3.id }),
    });
  });

  it("使用者篩選保留", () => {
    expect(revealFilter(filter({ user: 7, lift: lift3.id }), [seg(9, "2026-12-22", "2026-12-23", { liftId: lift5.id, siteId: south.id }, lift5, south)])).toEqual({
      hidden: 1,
      filter: filter({ user: 7, lift: null }),
    });
  });

  describe("補登後補好的那段（#128）", () => {
    it("補登的動作回傳的那段：只列出補好的那一筆，有效的日子、車、廠區、使用者照預約", () => {
      const reserved = item(reservation({ id: 21, startDate: "2026-11-10", endDate: "2026-11-12", activeRange: { from: "2026-11-10", to: "2026-11-12" }, activeDays: 3, liftId: lift5.id, siteId: south.id, liftCode: "5", liftSerialNumber: "SN-5" }), lift5, south);
      const other = item(reservation({ id: 4, startDate: "2026-11-11", endDate: "2026-11-11", activeRange: { from: "2026-11-11", to: "2026-11-11" }, activeDays: 1 }));

      expect(segmentsOf([other, reserved], [21], TODAY).map((s) => [s.id, s.activeFrom, s.activeTo, s.liftId, s.siteId, s.liftLabel, s.userId])).toEqual([
        [21, "2026-11-10", "2026-11-12", lift5.id, south.id, "南廠 SN-5", 7],
      ]);
    });

    it("補登上個月：在目前日期範圍以外，提示並把範圍往前擴大到涵蓋它", () => {
      expect(revealFilter(filter(), [seg(21, "2026-11-10", "2026-11-12")])).toEqual({ hidden: 1, filter: filter({ from: "2026-11-10" }) });
    });

    it("補登的車、廠區和篩選的不同：清掉車和廠區的篩選，使用者篩選保留", () => {
      expect(revealFilter(filter({ site: north.id, lift: lift3.id, user: 7 }), [seg(21, "2026-12-22", "2026-12-23", { liftId: lift5.id, siteId: south.id }, lift5, south)])).toEqual({
        hidden: 1,
        filter: filter({ site: null, lift: null, user: 7 }),
      });
    });

    it("補登給篩選以外的使用者：清掉使用者篩選", () => {
      expect(revealFilter(filter({ user: 9 }), [seg(21, "2026-12-22", "2026-12-23")])).toEqual({ hidden: 1, filter: filter({ user: null }) });
    });

    it("補好的那段已經在列表上：不提示", () => {
      expect(revealFilter(filter({ site: north.id, lift: lift3.id, user: 7 }), [seg(21, "2026-12-22", "2026-12-23")])).toBeNull();
    });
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

  it("使用者在那幾天已經預約了同一台：也放在日期欄位並列出卡住的日期", () => {
    expect(
      reserveErrorView({ code: "lift_taken", message: "王小明在 12/20（日）已經預約了自走車 北廠 3", blockedDates: ["2026-12-20"] }),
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
  const lookups = { sites: [north, south], lifts: [lift3, lift5] };

  it("每筆列出預約人、預約當時的廠區＋車子現在的出廠序號（換廠區以後也是預約當時的廠區），以及被取消的是哪幾天（不是整段的日期範圍）", () => {
    const r = { ...reservation({ startDate: "2026-12-10", endDate: "2026-12-20" }), userName: "王小明", userPhone: null, userTrade: null };

    expect(cancelledDaysItems([{ reservation: r, days: { from: "2026-12-15", to: "2026-12-20" } }], lookups)).toEqual([
      { id: 1, date: "2026-12-15", endDate: "2026-12-20", userId: 7, userName: "王小明", liftLabel: "北廠 SN-3" },
    ]);
  });

  it("出廠序號用車子現在的，不用預約記下的 TEMP-（#266）", () => {
    const r = reservation({ liftSerialNumber: "TEMP-3" });
    const items = cancelledDaysItems([{ reservation: r, days: { from: "2026-12-20", to: "2026-12-20" } }], { sites: [north], lifts: [{ ...lift3, serialNumber: "19827" }] });

    expect(items.map((i) => i.liftLabel)).toEqual(["北廠 19827"]);
  });

  it("停用使用者：預約上沒有名字時用被停用的人的名字；他在不同車上的預約各自寫出出廠序號", () => {
    const items = cancelledDaysItems(
      [
        { reservation: reservation({ id: 2 }), days: { from: "2026-12-15", to: "2026-12-15" } },
        { reservation: reservation({ id: 3, liftId: lift5.id, siteId: south.id, liftCode: "5", liftSerialNumber: "SN-5" }), days: { from: "2026-12-18", to: "2026-12-19" } },
      ],
      { ...lookups, userName: "李小華" },
    );

    expect(items).toEqual([
      { id: 2, date: "2026-12-15", endDate: "2026-12-15", userId: 7, userName: "李小華", liftLabel: "北廠 SN-3" },
      { id: 3, date: "2026-12-18", endDate: "2026-12-19", userId: 7, userName: "李小華", liftLabel: "南廠 SN-5" },
    ]);
  });
});

describe("補登時日期選擇器不能點的日子（#140）", () => {
  it("選好開始日後，結束日只能選開始日到開始日 + 13 天", () => {
    expect(isReserveDateDisabled("2026-12-20", "2026-12-20")).toBe(false);
    expect(isReserveDateDisabled("2027-01-02", "2026-12-20")).toBe(false);
    expect(isReserveDateDisabled("2027-01-03", "2026-12-20")).toBe(true);
  });

  it("先選結束日再選開始日：開始日只能選結束日前 13 天到結束日", () => {
    expect(isReserveDateDisabled("2026-12-20", "2027-01-02")).toBe(false);
    expect(isReserveDateDisabled("2026-12-19", "2027-01-02")).toBe(true);
  });

  it("還沒有另一端的日子時都能點：開始日不限制，包括過去", () => {
    expect(isReserveDateDisabled("2020-01-01", null)).toBe(false);
    expect(isReserveDateDisabled("2030-12-31", null)).toBe(false);
  });
});

describe("補登時日期選擇器拿哪一天當另一端（#192）", () => {
  const formStart = "2026-12-22";

  /** 選擇器送出整段時的驗證：先驗開始日（不給 from），再驗結束日（from 是開始日）。回傳兩端各自是不是不能選 */
  const submitDisabled = (start: string, end: string, state: { picking: "start" | "end"; pickedStart: string | null }) => [
    isReserveDateDisabled(start, reserveOtherEnd({ from: null, formStart, ...state })),
    isReserveDateDisabled(end, reserveOtherEnd({ from: start, formStart, ...state })),
  ];

  it("往未來選離表單原本的日期超過 13 天的一段，送出時兩端都可以選", () => {
    expect(submitDisabled("2027-01-11", "2027-01-15", { picking: "end", pickedStart: "2027-01-11" })).toEqual([false, false]);
  });

  it("往過去選離表單原本的日期超過 13 天的一段，送出時兩端都可以選", () => {
    expect(submitDisabled("2026-12-01", "2026-12-03", { picking: "end", pickedStart: "2026-12-01" })).toEqual([false, false]);
  });

  it("先選較晚的日子再選較早的日子，對調後送出時兩端都可以選", () => {
    // 選擇器在同一次點擊裡對調並驗證，這時記下的開始日還是先選的 2027-01-11
    expect(submitDisabled("2027-01-05", "2027-01-11", { picking: "end", pickedStart: "2027-01-11" })).toEqual([false, false]);
  });

  it("先選結束日再選開始日，送出時兩端都可以選", () => {
    expect(submitDisabled("2027-01-11", "2027-01-15", { picking: "start", pickedStart: formStart })).toEqual([false, false]);
  });

  it("超過 14 天的一段，送出時結束日照樣不能選", () => {
    expect(submitDisabled("2027-01-11", "2027-01-25", { picking: "end", pickedStart: "2027-01-11" })).toEqual([false, true]);
  });

  it("這次選好開始日後，結束日只能選到這次的開始日 + 13 天，不看表單原本的開始日", () => {
    const other = reserveOtherEnd({ from: "2027-01-11", picking: "end", pickedStart: "2027-01-11", formStart });

    expect(isReserveDateDisabled("2027-01-24", other)).toBe(false);
    expect(isReserveDateDisabled("2027-01-25", other)).toBe(true);
  });

  it("只點結束日欄位、開始日沒動過時，用表單裡的開始日限制結束日", () => {
    const other = reserveOtherEnd({ from: null, picking: "end", pickedStart: null, formStart });

    expect(isReserveDateDisabled("2027-01-04", other)).toBe(false);
    expect(isReserveDateDisabled("2027-01-05", other)).toBe(true);
  });

  it("正在選開始日、另一端這次還沒選過時不限制", () => {
    expect(reserveOtherEnd({ from: null, picking: "start", pickedStart: null, formStart })).toBeNull();
  });
});

describe("手機的預約卡片（#141）", () => {
  it("卡片依建立時間由新到舊排，跟表格預設的排序一樣；建立時間相同時預約編號大的在前", () => {
    const older = rowOf(item(reservation({ id: 1, createdAt: new Date("2026-12-10T02:00:00Z") })));
    const newer = rowOf(item(reservation({ id: 2, createdAt: new Date("2026-12-18T02:00:00Z") })));
    const sameTime = rowOf(item(reservation({ id: 3, createdAt: new Date("2026-12-18T02:00:00Z") })));
    const rows = [older, newer, sameTime];
    expect(cardOrder(rows).map((r) => r.id)).toEqual([3, 2, 1]);
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3]);
  });

  it("有效的日子和整段不同時（取消或提早結束過），寫出還有效的日子；相同或整段取消時不寫", () => {
    const partly = rowOf(item(reservation({ activeRange: { from: "2026-12-22", to: "2026-12-25" }, activeDays: 4 })));
    expect(activeRangeNote(partly, TODAY)).toMatch(/^有效：/);
    expect(activeRangeNote(rowOf(item(reservation({}))), TODAY)).toBeNull();
    const cancelled = rowOf(item(reservation({ status: "cancelled", activeRange: null, activeDays: 0 })));
    expect(activeRangeNote(cancelled, TODAY)).toBeNull();
  });

  it("有效的日子不是今年時寫出年份（#186）", () => {
    const partly = rowOf(item(reservation({ activeRange: { from: "2026-12-22", to: "2026-12-25" }, activeDays: 4 })));
    expect(activeRangeNote(partly, "2027-01-05")).toBe("有效：2026/12/22（二）–2026/12/25（五）");
  });

  it("「取消／改派」：還有有效日子的預約帶出有效的日子、車和預約人；車寫成「廠區＋出廠序號」，灰字是車號和名稱", () => {
    const row = rowOf(item(reservation({ id: 9, activeRange: { from: "2026-12-22", to: "2026-12-25" }, note: "外牆" })));
    expect(manageTarget(row)).toEqual({
      id: 9,
      date: "2026-12-20",
      endDate: "2026-12-25",
      activeFrom: "2026-12-22",
      activeTo: "2026-12-25",
      liftId: lift3.id,
      liftLabel: "北廠 SN-3",
      liftDetail: "3　三號車",
      userId: 7,
      userName: "王小明",
      note: "外牆",
      lineNotification: null,
      reassignment: null,
    });
  });

  it("已取消的預約沒有「取消／改派」", () => {
    const cancelled = rowOf(item(reservation({ status: "cancelled", activeRange: null, activeDays: 0 })));
    expect(manageTarget(cancelled)).toBeNull();
  });
});

describe("取消／改派預設處理的日子（#151）", () => {
  const active = { activeFrom: "2026-12-18", activeTo: "2026-12-23" };

  it("從車況表點某一格進來：只有點的那一天，點到過去的日子也一樣", () => {
    expect(defaultManageDays(active, "2026-12-21")).toEqual({ from: "2026-12-21", to: "2026-12-21" });
    expect(defaultManageDays(active, "2026-12-18")).toEqual({ from: "2026-12-18", to: "2026-12-18" });
  });

  it("從預約管理列表進來，沒有點特定日期：整段有效的日子", () => {
    expect(defaultManageDays(active)).toEqual({ from: "2026-12-18", to: "2026-12-23" });
  });
});

describe("要處理的日子裡已經過去的日子（#151）", () => {
  const today = "2026-12-21";

  it("部分過去：只回傳今天以前的日子，今天不算過去", () => {
    expect(pastDays({ from: "2026-12-18", to: "2026-12-23" }, today)).toEqual({ from: "2026-12-18", to: "2026-12-20" });
    expect(pastDays({ from: "2026-12-18", to: "2026-12-21" }, today)).toEqual({ from: "2026-12-18", to: "2026-12-20" });
  });

  it("全部過去：回傳選的全部日子", () => {
    expect(pastDays({ from: "2026-12-18", to: "2026-12-19" }, today)).toEqual({ from: "2026-12-18", to: "2026-12-19" });
    expect(pastDays({ from: "2026-12-20", to: "2026-12-20" }, today)).toEqual({ from: "2026-12-20", to: "2026-12-20" });
  });

  it("只有今天：沒有過去的日子", () => {
    expect(pastDays({ from: today, to: today }, today)).toBeNull();
  });

  it("全部未來：沒有過去的日子", () => {
    expect(pastDays({ from: "2026-12-22", to: "2026-12-23" }, today)).toBeNull();
  });
});

describe("最近一次的 LINE 通知（#170）", () => {
  const notification = { id: 1, reservationId: 1, event: "cancelled", result: "sent", occurredAt: new Date("2026-12-21T14:30:00+08:00") } as const;

  it("寫出取消或改派、結果和時間；只有發送失敗標成失敗", () => {
    expect(lineNotificationLabel(notification, TODAY)).toEqual({ text: "取消的 LINE 通知已發送 12/21 14:30", failed: false });
    expect(lineNotificationLabel({ ...notification, event: "reassigned" }, TODAY)).toEqual({ text: "改派的 LINE 通知已發送 12/21 14:30", failed: false });
    expect(lineNotificationLabel({ ...notification, event: "reassigned", result: "failed" }, TODAY)).toEqual({
      text: "改派的 LINE 通知發送失敗 12/21 14:30",
      failed: true,
    });
    expect(lineNotificationLabel({ ...notification, event: "reserved" }, TODAY)).toEqual({ text: "預約成功的 LINE 通知已發送 12/21 14:30", failed: false });
    expect(lineNotificationLabel({ ...notification, event: "reserved", result: "failed" }, TODAY)).toEqual({
      text: "預約成功的 LINE 通知發送失敗 12/21 14:30",
      failed: true,
    });
    expect(lineNotificationLabel({ ...notification, result: "skipped_self" }, TODAY)).toEqual({
      text: "取消的 LINE 通知未發送（本人操作）12/21 14:30",
      failed: false,
    });
  });

  it("不是今年的通知，時間加上年份", () => {
    expect(lineNotificationLabel(notification, "2027-01-05").text).toBe("取消的 LINE 通知已發送 2026/12/21 14:30");
  });

  it("列表的一列帶出通知的文字；沒有紀錄時是 null", () => {
    const listed = item(reservation({}));

    expect(rowOf(listed).lineNotification).toBeNull();
    expect(rowOf({ ...listed, lastNotification: notification }).lineNotification).toEqual({ text: "取消的 LINE 通知已發送 12/21 14:30", failed: false });
  });
});

function step(id: number, patch: Partial<Reassignment> = {}): Reassignment {
  return {
    id,
    at: new Date("2026-12-21T06:30:00Z"),
    actorName: "陳經理",
    days: { from: "2026-12-28", to: "2026-12-29" },
    fromLabel: "北廠 3",
    toLabel: "南廠 5",
    ...patch,
  };
}

describe("改派標示（#174）", () => {
  it("換過車時寫次數和最近一次改派前的車", () => {
    const label = reassignmentLabel({ moved: [step(2, { fromLabel: "南廠 5", toLabel: "北廠 3" }), step(1)], movedOut: [] }, TODAY);

    expect(label?.lines).toEqual(["已改派 2 次，原為 南廠 5"]);
  });

  it("改派出去時寫日期和新的車；超過一次時寫最近一次和總次數", () => {
    expect(reassignmentLabel({ moved: [], movedOut: [step(1)] }, TODAY)?.lines).toEqual(["12/28（一）–12/29（二）已改派到 南廠 5"]);
    const twice = [step(4, { days: { from: "2026-12-26", to: "2026-12-26" }, toLabel: "北廠 7" }), step(1)];
    expect(reassignmentLabel({ moved: [], movedOut: twice }, TODAY)?.lines).toEqual(["12/26（六）已改派到 北廠 7 等 2 次"]);
  });

  it("換車和改派出去都有時各寫一行，小視窗合在一起由新到舊", () => {
    const label = reassignmentLabel({ moved: [step(3), step(1, { at: new Date("2025-12-31T15:10:00Z"), actorName: "系統管理員" })], movedOut: [step(2)] }, TODAY);

    expect(label?.lines).toEqual(["已改派 2 次，原為 北廠 3", "12/28（一）–12/29（二）已改派到 南廠 5"]);
    expect(label?.steps.map((s) => [s.id, s.movedOut])).toEqual([
      [3, false],
      [2, true],
      [1, false],
    ]);
    expect(label?.steps[0]).toEqual({
      id: 3,
      atLabel: "12/21 14:30",
      actorName: "陳經理",
      daysLabel: "12/28（一）–12/29（二）",
      fromLabel: "北廠 3",
      toLabel: "南廠 5",
      movedOut: false,
    });
    expect(label?.steps[2]).toMatchObject({ atLabel: "2025/12/31 23:10", actorName: "系統管理員" });
  });

  it("沒有改派過時是 null；已取消的預約改派過時照樣標示，狀態仍是已取消", () => {
    expect(rowOf(item(reservation({}))).reassignment).toBeNull();
    const cancelled = item(reservation({ status: "cancelled", activeRange: null, activeDays: 0 }));
    const row = rowOf({ ...cancelled, reassignments: { moved: [step(1)], movedOut: [] } });

    expect([row.statusLabel, row.reassignment?.lines]).toEqual(["已取消", ["已改派 1 次，原為 北廠 3"]]);
  });

  it("改派的日子不是今年時寫出年份（#186）", () => {
    const out: Reassignment = { id: 1, at: new Date("2026-12-20T02:00:00Z"), actorName: "陳經理", days: { from: "2026-12-28", to: "2026-12-28" }, fromLabel: "北廠 3", toLabel: "南廠 5" };
    const label = reassignmentLabel({ moved: [], movedOut: [out] }, "2027-01-05");
    expect(label?.lines).toEqual(["2026/12/28（一）已改派到 南廠 5"]);
    expect(label?.steps[0].daysLabel).toBe("2026/12/28（一）");
  });
});

describe("管理對話框的改派狀況（#176）", () => {
  it("從預約列表開啟時帶出和列表相同的文字和經過；沒有改派過時是 null", () => {
    const row = rowOf({ ...item(reservation({})), reassignments: { moved: [step(2)], movedOut: [step(3)] } });

    expect(row.reassignment?.steps).toHaveLength(2);
    expect(manageTarget(row)?.reassignment).toEqual(row.reassignment);
    expect(manageTarget(rowOf(item(reservation({}))))?.reassignment).toBeNull();
  });
});

describe("管理對話框的 LINE 通知（#171）", () => {
  const notification = { id: 1, reservationId: 1, event: "reassigned", result: "failed", occurredAt: new Date("2026-12-21T14:30:00+08:00") } as const;

  it("從預約列表開啟時帶出和列表相同的通知文字；沒有紀錄時是 null", () => {
    const row = rowOf({ ...item(reservation({})), lastNotification: notification });

    expect(manageTarget(row)?.lineNotification).toEqual({ text: "改派的 LINE 通知發送失敗 12/21 14:30", failed: true });
    expect(manageTarget(row)?.lineNotification).toEqual(row.lineNotification);
    expect(manageTarget(rowOf(item(reservation({}))))?.lineNotification).toBeNull();
  });

  it("操作前寫明會發送 LINE 通知給預約人", () => {
    expect(notificationNotice(manageTarget(rowOf(item(reservation({ userId: 7 }))))!)).toBe("會發送 LINE 通知給王小明");
  });

  it("操作後的結果：照送出的結果是已發送或發送失敗；沒有送出任何通知時不猜測結果", () => {
    expect(notificationOutcome([{ result: "sent" }])).toBe("sent");
    expect(notificationOutcome([{ result: "failed" }])).toBe("failed");
    expect(notificationOutcome([])).toBeNull();
  });

  it("完成畫面的文字：已發送、發送失敗時請另外聯絡", () => {
    const ming = { userId: 7, userName: "王小明" };

    expect(notificationResultView("sent", ming, 8)).toEqual({ type: "success", text: "已發送 LINE 通知給王小明" });
    expect(notificationResultView("failed", ming, 8)).toEqual({ type: "error", text: "LINE 通知發送失敗，請另外聯絡王小明" });
    // 系統管理員不是使用者，沒有自己的預約
    expect(notificationResultView("failed", ming, null)).toEqual({ type: "error", text: "LINE 通知發送失敗，請另外聯絡王小明" });
  });

  it("處理自己的預約時，完成畫面照樣寫已發送給自己；發送失敗時不請人另外聯絡自己（#190）", () => {
    const self = { userId: 7, userName: "陳經理" };

    expect(notificationResultView("sent", self, 7)).toEqual({ type: "success", text: "已發送 LINE 通知給陳經理" });
    expect(notificationResultView("failed", self, 7)).toEqual({ type: "error", text: "LINE 通知發送失敗" });
  });
});

describe("補登前的 LINE 通知說明（#203）", () => {
  const ming = { id: 7, name: "王小明" };
  const notice = (patch: Partial<Parameters<typeof reserveNotice>[0]> = {}) => reserveNotice({ endDate: TODAY, user: ming, viewerUserId: 8, today: TODAY, ...patch });

  it("日期和使用者都選好、會發送時，寫明發給誰", () => {
    expect(notice()).toBe("會發送 LINE 通知給王小明");
    // 系統管理員沒有綁 LINE，沒有「自己」
    expect(notice({ viewerUserId: null })).toBe("會發送 LINE 通知給王小明");
  });

  it("日期或使用者還沒選時，不顯示說明", () => {
    expect(notice({ user: undefined })).toBeNull();
    expect(notice({ endDate: undefined })).toBeNull();
  });

  it("整段都是過去的日期時，寫日期都已經過去", () => {
    expect(notice({ endDate: "2026-12-19" })).toBe("日期都已經過去，不會發送 LINE 通知");
  });

  it("替自己補登時寫這是你自己的預約；日期又都已經過去時，寫日期的原因", () => {
    expect(notice({ viewerUserId: 7 })).toBe("這是你自己的預約，不會發送 LINE 通知");
    expect(notice({ viewerUserId: 7, endDate: "2026-12-19" })).toBe("日期都已經過去，不會發送 LINE 通知");
  });
});

describe("補登後的完成畫面（#203）", () => {
  const ming = { id: 7, name: "王小明" };
  const segment = rowOf(item(reservation({})));
  /** 看不到補好的那段的列表範圍 */
  const elsewhere = { ...EMPTY_RESERVATION_FILTER, from: "2027-01-01", to: "2027-01-31" };
  const done = (result: Parameters<typeof reserveDoneView>[0], filter: ReservationFilterValues | null = null) => reserveDoneView(result, { user: ming, viewerUserId: 8, filter });

  it("有發送時顯示結果和補好的那段；發送失敗時請另外聯絡", () => {
    expect(done({ notification: "sent", segments: [segment] })).toEqual({ segments: [segment], notification: { type: "success", text: "已發送 LINE 通知給王小明" } });
    expect(done({ notification: "failed", segments: [segment] })).toEqual({ segments: [segment], notification: { type: "error", text: "LINE 通知發送失敗，請另外聯絡王小明" } });
  });

  it("有發送但讀不到補好的那段時，仍顯示通知結果，而且分得出是讀不到", () => {
    expect(done({ notification: "sent", segments: null }, elsewhere)).toEqual({ segments: null, notification: { type: "success", text: "已發送 LINE 通知給王小明" } });
  });

  it("沒有發送時直接關閉；補好的那段不在列表範圍內時才列出那段，不帶通知結果", () => {
    expect(done({ notification: null, segments: [segment] })).toBeNull();
    expect(done({ notification: null, segments: [segment] }, EMPTY_RESERVATION_FILTER)).toBeNull();
    expect(done({ notification: null, segments: null }, elsewhere)).toBeNull();
    expect(done({ notification: null, segments: [segment] }, elsewhere)).toEqual({ segments: [segment] });
  });

  it("跨過午夜、預告和實際不同時，以送出後回傳的結果為準", () => {
    // 頁面的今天還是 12/25，預告會發送；送出時已經是 12/26，規則層沒有發送
    expect(reserveNotice({ endDate: "2026-12-25", user: ming, viewerUserId: 8, today: "2026-12-25" })).toBe("會發送 LINE 通知給王小明");
    expect(done({ notification: null, segments: [segment] })).toBeNull();
  });
});

describe("自走車異動的 LINE 通知結果（#172）", () => {
  const USER_IDS: Record<string, number> = { 王小明: 5, 李大華: 6, 陳經理: 8 };
  const cancelled = (id: number, userName: string, userId = USER_IDS[userName]) => ({ id, date: "2026-12-24", endDate: "2026-12-24", userId, userName, liftLabel: "北廠 3" });

  it("一則通知的結果標在它涵蓋的每一筆預約；沒有對應通知的不猜測結果", () => {
    const items = withNotificationResults(
      [cancelled(1, "王小明"), cancelled(2, "李大華"), cancelled(3, "王小明"), cancelled(4, "陳經理")],
      [
        { result: "failed", reservationIds: [1, 3] },
        { result: "sent", reservationIds: [2] },
      ],
    );

    expect(items.map((i) => [i.id, i.userName, i.notification])).toEqual([
      [1, "王小明", "failed"],
      [2, "李大華", "sent"],
      [3, "王小明", "failed"],
      [4, "陳經理", null],
    ]);
  });

  it("發送失敗的提示列出名字，同一個人只列一次；沒有人失敗時是 null", () => {
    const failed = (id: number, userName: string) => ({ ...cancelled(id, userName), notification: "failed" as const });
    const sent = { ...cancelled(9, "陳經理"), notification: "sent" as const };

    expect(failedNotificationText([failed(1, "王小明"), sent, failed(2, "李大華"), failed(3, "王小明")])).toBe("LINE 通知發送失敗：王小明、李大華，請另外聯絡");
    expect(failedNotificationText([sent])).toBeNull();
    expect(failedNotificationText([])).toBeNull();
  });

  it("不同人同名、都發送失敗時寫出人數，不會少聯絡一位", () => {
    const failed = (id: number, userId: number) => ({ ...cancelled(id, "王小明", userId), notification: "failed" as const });

    expect(failedNotificationText([failed(1, 5), failed(2, 9), failed(3, 5)])).toBe("LINE 通知發送失敗：王小明（2 位），請另外聯絡");
  });
});

describe("預約列表的篩選條件和網址參數（#186）", () => {
  const NONE: ReservationFilterValues = { from: null, to: null, site: null, lift: null, user: null };
  const known = { sites: [north, south], lifts: [lift3, lift5], users: [{ id: 7 }] };

  it("網址沒有參數時，日期範圍和其他條件都是不限", () => {
    expect(reservationFilterFromParams({}, known)).toEqual(NONE);
  });

  it("日期是空字串或格式不對時當作不限", () => {
    expect(reservationFilterFromParams({ from: "", to: "" }, known)).toEqual(NONE);
    expect(reservationFilterFromParams({ from: "2026-02-30", to: "明天" }, known)).toEqual(NONE);
  });

  it("只帶一端日期時，另一端是不限", () => {
    expect(reservationFilterFromParams({ from: "2026-12-01" }, known)).toEqual({ ...NONE, from: "2026-12-01" });
    expect(reservationFilterFromParams({ to: "2026-12-31" }, known)).toEqual({ ...NONE, to: "2026-12-31" });
  });

  it("認得的廠區、自走車、使用者會保留，不認得的當作全部", () => {
    expect(reservationFilterFromParams({ site: "2", lift: "5", user: "7" }, known)).toEqual({ ...NONE, site: 2, lift: 5, user: 7 });
    expect(reservationFilterFromParams({ site: "99", lift: "abc", user: "" }, known)).toEqual(NONE);
  });

  it("全部不限時網址沒有任何參數", () => {
    expect(reservationFilterQuery(NONE)).toBe("");
  });

  it("網址只寫入有設定的條件，轉回來是相同的條件", () => {
    expect(reservationFilterQuery({ ...NONE, from: "2026-12-01", lift: 5 })).toBe("from=2026-12-01&lift=5");
    const all: ReservationFilterValues = { from: "2026-12-01", to: "2026-12-31", site: 2, lift: 5, user: 7 };
    expect(reservationFilterFromParams(Object.fromEntries(new URLSearchParams(reservationFilterQuery(all))), known)).toEqual(all);
  });

  it("任何一個條件有設定就算有篩選，包含只設日期其中一端", () => {
    const patches: Partial<ReservationFilterValues>[] = [{ from: "2026-12-01" }, { to: "2026-12-31" }, { site: 2 }, { lift: 5 }, { user: 7 }];
    for (const patch of patches) expect(isReservationFiltered({ ...NONE, ...patch })).toBe(true);
  });

  it("全部不限時不算有篩選；清除篩選用的條件是全部不限", () => {
    expect(isReservationFiltered(NONE)).toBe(false);
    expect(EMPTY_RESERVATION_FILTER).toEqual(NONE);
  });
});
