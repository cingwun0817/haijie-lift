// 補登（#202）、取消、改派（#170）和自走車異動（#172）的 LINE 通知發送紀錄：執行指令、送出通知之後，從預約列表的查詢看每筆預約最近一次的紀錄。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStore } from "@/reservation/memory-store";
import { createReservationRules, type ReservationRules } from "@/reservation/rules";
import type { Store } from "@/reservation/store";
import { testSerialNumber } from "@/reservation/test-serial";
import type { CommandContext, CommandResult, DateRange, Lift, Role, User } from "@/reservation/types";
import { createLineAdapter, type LineAdapter } from "./adapter";
import { createRecordingLineClient, type RecordingLineClient } from "./client";
import type { WebhookEvent } from "./events";

const now = new Date("2026-12-21T14:00:00+08:00");
/** 送出通知的時間：比按下取消、改派晚一點 */
const deliveredAt = new Date("2026-12-21T14:30:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

let store: Store;
let rules: ReservationRules;
let client: RecordingLineClient;
let line: LineAdapter;
let errors: ReturnType<typeof vi.spyOn>;
let siteId: number;

beforeEach(async () => {
  store = createMemoryStore();
  rules = createReservationRules(store);
  client = createRecordingLineClient();
  line = createLineAdapter({ rules, client, channelSecret: "s", now: () => deliveredAt });
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  siteId = (await store.sites.insert({ name: "北廠", status: "active" })).id;
});

afterEach(() => errors.mockRestore());

const as = (user: User): CommandContext => ({ actor: { type: "user", userId: user.id }, now, channel: "platform" });

function person(name: string, role: Role = "user"): Promise<User> {
  return store.users.insert({ lineUserId: `U-${name}`, name, status: "active", role, note: "", phone: "0912345678", trade: "partition", createdAt: now });
}

function lift(code: string): Promise<Lift> {
  return store.lifts.insert({ siteId, serialNumber: testSerialNumber(), code, name: code, note: "", status: "available" });
}

function valueOf<T>(result: CommandResult<T>): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

async function reserve(user: User, on: Lift, from = "2026-12-24", to = from) {
  return valueOf(await rules.commands.adminReserve(admin, { userId: user.id, liftId: on.id, startDate: from, endDate: to }));
}

async function cancel(ctx: CommandContext, id: number, days?: DateRange) {
  const result = await rules.commands.adminCancelReservation(ctx, id, days);
  const value = valueOf(result);
  return { value, report: await line.deliverNotifications(result.ok ? result.notifications : []) };
}

async function reassign(ctx: CommandContext, id: number, to: Lift, days?: DateRange) {
  const result = await rules.commands.reassignReservation(ctx, id, to.id, days);
  const value = valueOf(result);
  return { value, report: await line.deliverNotifications(result.ok ? result.notifications : []) };
}

function failPush() {
  client.push = async () => {
    throw new Error("LINE API 500");
  };
}

/** 預約列表上這筆預約最近一次的 LINE 通知：[事件, 結果, 時間]；沒有紀錄時是 null */
async function listed(id: number) {
  const { rows } = await rules.queries.reservationList();
  const row = rows.find((r) => r.reservation.id === id);
  if (!row) throw new Error(`列表裡沒有預約 ${id}`);
  const n = row.lastNotification;
  return n && [n.event, n.result, n.occurredAt];
}

const pushes = () => client.sent.filter((s) => s.kind === "push");

describe("補登的 LINE 通知（#202）", () => {
  /** 補登一段日期並送出通知 */
  async function book(ctx: CommandContext, user: User, on: Lift, from: string, to = from, note = "") {
    const result = await rules.commands.adminReserve(ctx, { userId: user.id, liftId: on.id, startDate: from, endDate: to, note });
    const value = valueOf(result);
    return { value, report: await line.deliverNotifications(result.ok ? result.notifications : []) };
  }

  it("管理者替別人補登時，只送出一則訊息給預約人，預約列表和車況表都帶出「預約成功、已發送」和時間", async () => {
    const boss = await person("陳經理", "manager");

    const { value, report } = await book(as(boss), await person("王小明"), await lift("A-01"), "2026-12-24");

    expect(pushes()).toHaveLength(1);
    expect(pushes()[0]).toMatchObject({ to: "U-王小明" });
    expect(report.results).toEqual([{ userId: value.userId, kind: "reservation.reserved_by_manager", result: "sent", reservationIds: [value.id] }]);
    expect(await listed(value.id)).toEqual(["reserved", "sent", deliveredAt]);
    const { rows } = await rules.queries.board(now);
    const onBoard = rows.flatMap((r) => r.cells).find((c) => c.reservation?.id === value.id)?.reservation?.lastNotification;
    expect(onBoard).toMatchObject({ event: "reserved", result: "sent", occurredAt: deliveredAt });
  });

  it("訊息寫出整段日期（包括過去的日子）、廠區、出廠序號和備註，不寫車號和車名，附和圖文選單相同的「我的預約」按鈕", async () => {
    const a01 = await store.lifts.insert({ siteId, serialNumber: "19827", code: "A-01", name: "一號車", note: "", status: "available" });
    await book(admin, await person("王小明"), a01, "2026-12-20", "2026-12-22", "早上 7 點到場");

    const [message] = pushes()[0].messages;
    expect(message).toMatchObject({ type: "flex", altText: "管理者已幫你預約 12/20（日）–12/22（二），共 3 天：北廠 19827" });
    const json = JSON.stringify(message);
    for (const text of ["預約成功", "管理者已幫你預約", '"text":"19827"', "早上 7 點到場", '"data":"action=my-reservations"']) expect(json).toContain(text);
    expect(json).not.toMatch(/A-01|一號車/);
  });

  it.each([
    ["結束日是今天", "2026-12-19", "2026-12-21", 1],
    ["日期跨過今天", "2026-12-19", "2026-12-23", 1],
    ["結束日是昨天", "2026-12-19", "2026-12-20", 0],
  ])("%s時（%s–%s）送出 %i 則", async (_, from, to, count) => {
    const { value } = await book(admin, await person("王小明"), await lift("A-01"), from, to);

    expect(pushes()).toHaveLength(count);
    expect(await listed(value.id)).toEqual(count ? ["reserved", "sent", deliveredAt] : null);
  });

  it.each([
    ["午夜前", "2026-12-21T23:59:59+08:00", 1],
    ["午夜後", "2026-12-22T00:00:00+08:00", 0],
  ])("今天以台灣時間為準：結束日 12/21，台灣時間%s（%s）補登時送出 %i 則", async (_, at, count) => {
    const { value } = await book({ ...admin, now: new Date(at) }, await person("王小明"), await lift("A-01"), "2026-12-21");

    expect(pushes()).toHaveLength(count);
    expect((await listed(value.id)) !== null).toBe(count === 1);
  });

  it("管理者替自己補登時不送出訊息，也沒有紀錄", async () => {
    const boss = await person("陳經理", "manager");

    const { value } = await book(as(boss), boss, await lift("A-01"), "2026-12-24");

    expect(pushes()).toEqual([]);
    expect(await listed(value.id)).toBeNull();
  });

  it("系統管理員替別人補登時照樣發送", async () => {
    const { value } = await book(admin, await person("王小明"), await lift("A-01"), "2026-12-24");

    expect(pushes()).toHaveLength(1);
    expect(await listed(value.id)).toEqual(["reserved", "sent", deliveredAt]);
  });

  it("LINE 發送失敗時，補登仍然成立，紀錄是「發送失敗」", async () => {
    failPush();

    const { value, report } = await book(admin, await person("王小明"), await lift("A-01"), "2026-12-24");

    expect(report).toMatchObject({ delivered: 0, failed: 1 });
    expect((await rules.queries.reservationList()).rows[0].reservation.status).toBe("active");
    expect(await listed(value.id)).toEqual(["reserved", "failed", deliveredAt]);
  });

  it("存紀錄失敗時，補登仍然成立，回報真正的發送結果，錯誤寫進伺服器記錄", async () => {
    const broken = new Error("資料庫斷線");
    store.reservationNotifications.insert = async () => {
      throw broken;
    };

    const { value, report } = await book(admin, await person("王小明"), await lift("A-01"), "2026-12-24");

    expect(value.status).toBe("active");
    expect(report).toMatchObject({ delivered: 1, failed: 0, results: [{ result: "sent" }] });
    expect(errors.mock.calls.flat()).toContain(broken);
    expect(await listed(value.id)).toBeNull();
  });

  it("有一天已被別人預約、補登失敗時，不產生通知", async () => {
    const a01 = await lift("A-01");
    await reserve(await person("李大華"), a01, "2026-12-25");
    const ming = await person("王小明");

    const result = await rules.commands.adminReserve(admin, { userId: ming.id, liftId: a01.id, startDate: "2026-12-24", endDate: "2026-12-26" });

    expect(result.ok).toBe(false);
    expect("notifications" in result).toBe(false);
  });

  it("補登後改派其中幾天再取消時，只帶出最近一次；拆出來的預約不複製補登的紀錄", async () => {
    const { value: r } = await book(admin, await person("王小明"), await lift("A-01"), "2026-12-24", "2026-12-28");

    const moved = await reassign(admin, r.id, await lift("B-02"), { from: "2026-12-25", to: "2026-12-26" });
    expect(await listed(r.id)).toEqual(["reassigned", "sent", deliveredAt]);
    expect(await listed(moved.value.split!.id)).toBeNull();

    await cancel(admin, r.id);
    expect(await listed(r.id)).toEqual(["cancelled", "sent", deliveredAt]);
  });

  it("使用者在聊天室自己預約時，沒有推播，也沒有紀錄", async () => {
    const ming = await person("王小明");
    const a01 = await lift("A-01");
    const event = {
      type: "postback",
      replyToken: "t",
      source: { type: "user", userId: ming.lineUserId },
      postback: { data: `action=book-no-note&lift=${a01.id}&start=2026-12-24&end=2026-12-24` },
    } as WebhookEvent;

    await line.handleEvent(event);

    const { rows } = await rules.queries.reservationList();
    expect(rows).toHaveLength(1);
    expect(client.sent.map((s) => s.kind)).toEqual(["reply"]);
    expect(await listed(rows[0].reservation.id)).toBeNull();
  });
});

describe("取消、改派的 LINE 通知紀錄", () => {
  it("取消別人的預約並發送成功後，預約列表帶出「取消、已發送」和發送時間", async () => {
    const r = await reserve(await person("王小明"), await lift("A-01"));
    expect(await listed(r.id)).toBeNull();

    await cancel(admin, r.id);

    expect(pushes()).toHaveLength(1);
    expect(await listed(r.id)).toEqual(["cancelled", "sent", deliveredAt]);
  });

  it("改派別人的預約並發送成功後，預約列表帶出「改派、已發送」和發送時間", async () => {
    const r = await reserve(await person("王小明"), await lift("A-01"));

    await reassign(admin, r.id, await lift("B-02"));

    expect(await listed(r.id)).toEqual(["reassigned", "sent", deliveredAt]);
  });

  it("LINE 發送失敗時，取消仍然成立，紀錄是「發送失敗」", async () => {
    const r = await reserve(await person("王小明"), await lift("A-01"));
    failPush();

    const { report } = await cancel(admin, r.id);

    expect(report).toMatchObject({ delivered: 0, failed: 1 });
    expect((await rules.queries.reservationList()).rows[0].reservation.status).toBe("cancelled");
    expect(await listed(r.id)).toEqual(["cancelled", "failed", deliveredAt]);
  });

  it("LINE 發送失敗時，改派仍然成立，紀錄是「發送失敗」", async () => {
    const r = await reserve(await person("王小明"), await lift("A-01"));
    const b02 = await lift("B-02");
    failPush();

    await reassign(admin, r.id, b02);

    expect((await rules.queries.reservationList()).rows[0].reservation.liftId).toBe(b02.id);
    expect(await listed(r.id)).toEqual(["reassigned", "failed", deliveredAt]);
  });

  it("管理者取消自己的預約時，送出一則和別人相同的訊息給自己，紀錄是「已發送」（#190）", async () => {
    const boss = await person("陳經理", "manager");
    const a01 = await lift("A-01");
    const own = await reserve(boss, a01);
    await cancel(as(boss), own.id);
    // 同一台車、同一天，換成別人的預約
    const other = await reserve(await person("王小明"), a01);
    await cancel(as(boss), other.id);

    const [toSelf, toOther] = pushes();
    expect(pushes()).toHaveLength(2);
    expect(toSelf).toMatchObject({ to: "U-陳經理" });
    expect(toOther).toMatchObject({ to: "U-王小明" });
    expect(toSelf.messages).toEqual(toOther.messages);
    expect(await listed(own.id)).toEqual(["cancelled", "sent", deliveredAt]);
  });

  it("管理者改派自己的預約其中幾天時，只送出一則訊息給自己，新預約和原本的預約都是「已發送」（#190）", async () => {
    const boss = await person("陳經理", "manager");
    const r = await reserve(boss, await lift("A-01"), "2026-12-24", "2026-12-28");

    const { value } = await reassign(as(boss), r.id, await lift("B-02"), { from: "2026-12-25", to: "2026-12-26" });

    expect(pushes()).toHaveLength(1);
    expect(pushes()[0]).toMatchObject({ to: "U-陳經理" });
    expect(await listed(r.id)).toEqual(["reassigned", "sent", deliveredAt]);
    expect(await listed(value.reassigned.id)).toEqual(["reassigned", "sent", deliveredAt]);
    expect(await listed(value.split!.id)).toBeNull();
  });

  it("發給自己的訊息失敗時，取消和改派自己的預約仍然成立，紀錄是「發送失敗」（#190）", async () => {
    const boss = await person("陳經理", "manager");
    const a01 = await lift("A-01");
    const b02 = await lift("B-02");
    const cancelled = await reserve(boss, a01, "2026-12-24");
    const moved = await reserve(boss, a01, "2026-12-25");
    failPush();

    expect((await cancel(as(boss), cancelled.id)).value.reservation.status).toBe("cancelled");
    expect((await reassign(as(boss), moved.id, b02)).value.reassigned.liftId).toBe(b02.id);

    expect(await listed(cancelled.id)).toEqual(["cancelled", "failed", deliveredAt]);
    expect(await listed(moved.id)).toEqual(["reassigned", "failed", deliveredAt]);
  });

  it("只取消中間幾天時記在原本的預約；被拆出來的後半段沒有紀錄", async () => {
    const r = await reserve(await person("王小明"), await lift("A-01"), "2026-12-24", "2026-12-28");

    const { value } = await cancel(admin, r.id, { from: "2026-12-25", to: "2026-12-26" });

    expect(await listed(r.id)).toEqual(["cancelled", "sent", deliveredAt]);
    expect(await listed(value.split!.id)).toBeNull();
  });

  it("只改派中間幾天時，新車上的新預約和原本的預約都有紀錄；被拆出來的後半段沒有紀錄", async () => {
    const r = await reserve(await person("王小明"), await lift("A-01"), "2026-12-24", "2026-12-28");

    const { value } = await reassign(admin, r.id, await lift("B-02"), { from: "2026-12-25", to: "2026-12-26" });

    expect(pushes()).toHaveLength(1);
    expect(value.reassigned.id).not.toBe(r.id);
    expect(await listed(r.id)).toEqual(["reassigned", "sent", deliveredAt]);
    expect(await listed(value.reassigned.id)).toEqual(["reassigned", "sent", deliveredAt]);
    expect(await listed(value.split!.id)).toBeNull();
  });

  it("先改派再取消時，只帶出最近一次（取消）", async () => {
    const r = await reserve(await person("王小明"), await lift("A-01"));

    await reassign(admin, r.id, await lift("B-02"));
    failPush();
    await cancel(admin, r.id);

    expect(await listed(r.id)).toEqual(["cancelled", "failed", deliveredAt]);
  });

  it("改派後使用者又自己取消時，顯示的仍是改派的紀錄", async () => {
    const ming = await person("王小明");
    const r = await reserve(ming, await lift("A-01"));

    await reassign(admin, r.id, await lift("B-02"));
    valueOf(await rules.commands.cancelReservation({ actor: { type: "user", userId: ming.id }, now }, r.id));

    expect((await rules.queries.reservationList()).rows[0].reservation.status).toBe("cancelled");
    expect(await listed(r.id)).toEqual(["reassigned", "sent", deliveredAt]);
  });

  it("停用使用者造成的取消沒有紀錄", async () => {
    const ming = await person("王小明");
    const r = await reserve(ming, await lift("A-01"));

    const result = await rules.commands.disableUser(admin, ming.id);
    await line.deliverNotifications(result.ok ? result.notifications : []);

    expect((await rules.queries.reservationList()).rows[0].reservation.status).toBe("cancelled");
    expect(await listed(r.id)).toBeNull();
  });

  it("送出後回報每一則的結果和受影響的預約", async () => {
    const r = await reserve(await person("王小明"), await lift("A-01"), "2026-12-24", "2026-12-28");
    const s = await reserve(await person("李大華"), await lift("C-03"));

    const sent = await reassign(admin, r.id, await lift("B-02"), { from: "2026-12-25", to: "2026-12-26" });
    failPush();
    const failed = await cancel(admin, s.id);

    expect(sent.report).toEqual({
      delivered: 1,
      failed: 0,
      results: [{ userId: r.userId, kind: "reservation.reassigned", result: "sent", reservationIds: [r.id, sent.value.reassigned.id] }],
    });
    expect(failed.report).toEqual({
      delivered: 0,
      failed: 1,
      results: [{ userId: s.userId, kind: "reservation.cancelled_by_manager", result: "failed", reservationIds: [s.id] }],
    });
  });

  describe("存紀錄失敗時", () => {
    const broken = new Error("資料庫斷線");
    beforeEach(() => {
      store.reservationNotifications.insert = async () => {
        throw broken;
      };
    });

    it("取消仍然成立，回報真正的發送結果，錯誤寫進伺服器記錄，列表留白", async () => {
      const r = await reserve(await person("王小明"), await lift("A-01"));

      const { value, report } = await cancel(admin, r.id);

      expect(value.reservation.status).toBe("cancelled");
      expect(pushes()).toHaveLength(1);
      expect(report).toMatchObject({ delivered: 1, failed: 0, results: [{ result: "sent" }] });
      expect(errors.mock.calls.flat()).toContain(broken);
      expect(await listed(r.id)).toBeNull();
    });

    it("管理者改派自己的預約仍然成立，回報真正的發送結果，錯誤寫進伺服器記錄（#190）", async () => {
      const boss = await person("陳經理", "manager");
      const r = await reserve(boss, await lift("A-01"));
      const b02 = await lift("B-02");

      const { value, report } = await reassign(as(boss), r.id, b02);

      expect(value.reassigned.liftId).toBe(b02.id);
      expect(report).toMatchObject({ delivered: 1, failed: 0, results: [{ result: "sent" }] });
      expect(errors.mock.calls.flat()).toContain(broken);
    });
  });

  it("讀不到紀錄時，預約列表照常列出預約、通知留白，錯誤寫進伺服器記錄", async () => {
    const r = await reserve(await person("王小明"), await lift("A-01"));
    await cancel(admin, r.id);
    const broken = new Error("資料庫斷線");
    store.reservationNotifications.latest = async () => {
      throw broken;
    };

    expect(await listed(r.id)).toBeNull();
    expect(errors.mock.calls.flat()).toContain(broken);
  });

  it("預約列表用一次查詢取得這一頁所有預約的最近一次紀錄", async () => {
    const ming = await person("王小明");
    const a01 = await lift("A-01");
    const ids = [(await reserve(ming, a01, "2026-12-24")).id, (await reserve(ming, a01, "2026-12-25")).id, (await reserve(ming, a01, "2026-12-26")).id];
    const latest = vi.spyOn(store.reservationNotifications, "latest");

    await rules.queries.reservationList();

    expect(latest).toHaveBeenCalledTimes(1);
    expect([...latest.mock.calls[0][0]].sort()).toEqual(ids);
  });

  describe("車況表（#171）", () => {
    /** 車況表上每個有預約的格子：[預約 id, 最近一次通知的事件和結果] */
    async function onBoard() {
      const { rows } = await rules.queries.board(now);
      return rows.flatMap((r) =>
        r.cells.flatMap(({ reservation: r }) => (r ? [[r.id, r.lastNotification && [r.lastNotification.event, r.lastNotification.result]]] : [])),
      );
    }

    it("車況表的預約帶出和預約列表相同的最近一次紀錄；沒有紀錄時是 null", async () => {
      const r = await reserve(await person("王小明"), await lift("A-01"));
      const s = await reserve(await person("李大華"), await lift("C-03"));

      await reassign(admin, r.id, await lift("B-02"));

      // 列的順序依出廠序號，這裡只看每筆預約帶出的紀錄
      expect(await onBoard()).toEqual(
        expect.arrayContaining([
          [r.id, ["reassigned", "sent"]],
          [s.id, null],
        ]),
      );
      expect(await onBoard()).toHaveLength(2);
      expect(await listed(r.id)).toEqual(["reassigned", "sent", deliveredAt]);
    });

    it("車況表用一次查詢取得這一段所有預約的紀錄，跨好幾天的預約只問一次", async () => {
      const r = await reserve(await person("王小明"), await lift("A-01"), "2026-12-24", "2026-12-26");
      const s = await reserve(await person("李大華"), await lift("B-02"));
      const latest = vi.spyOn(store.reservationNotifications, "latest");

      await rules.queries.board(now);

      expect(latest.mock.calls).toEqual([[[r.id, s.id]]]);
    });

    it("讀不到紀錄時，車況表照常列出預約、通知留白", async () => {
      const r = await reserve(await person("王小明"), await lift("A-01"));
      store.reservationNotifications.latest = async () => {
        throw new Error("資料庫斷線");
      };

      expect(await onBoard()).toEqual([[r.id, null]]);
    });
  });
});

describe("自走車異動的 LINE 通知紀錄（#172）", () => {
  type Change = "maintenance" | "retired" | "moved";

  /** 設成維修中、除役或換到別的廠區，並送出通知 */
  async function change(ctx: CommandContext, on: Lift, to: Change) {
    if (to === "moved") {
      const south = await store.sites.insert({ name: "南廠", status: "active" });
      const result = await rules.commands.moveLift(ctx, on.id, { siteId: south.id, confirmed: true });
      valueOf(result);
      return line.deliverNotifications(result.ok ? result.notifications : []);
    }
    const result = await rules.commands.setLiftStatus(ctx, on.id, to);
    valueOf(result);
    return line.deliverNotifications(result.ok ? result.notifications : []);
  }

  /** 只有這位使用者發送失敗 */
  function failPushTo(user: User) {
    const push = client.push.bind(client);
    client.push = async (to, messages) => {
      if (to === user.lineUserId) throw new Error("LINE API 500");
      await push(to, messages);
    };
  }

  it.each(["maintenance", "retired", "moved"] as const)("自走車異動（%s）：同一位預約人的每一筆預約都留下「取消、已發送」，但只送出一則訊息", async (to) => {
    const a01 = await lift("A-01");
    const ming = await person("王小明");
    // 第一筆是進行中的預約，只有今天起的日子被取消
    const ongoing = await reserve(ming, a01, "2026-12-20", "2026-12-22");
    const later = await reserve(ming, a01, "2026-12-24", "2026-12-25");
    const otherLift = await reserve(ming, await lift("B-02"), "2026-12-24");

    const report = await change(admin, a01, to);

    expect(pushes()).toHaveLength(1);
    expect(report.results).toEqual([{ userId: ming.id, kind: "reservation.cancelled_by_lift", result: "sent", reservationIds: [ongoing.id, later.id] }]);
    expect(await listed(ongoing.id)).toEqual(["cancelled", "sent", deliveredAt]);
    expect(await listed(later.id)).toEqual(["cancelled", "sent", deliveredAt]);
    expect(await listed(otherLift.id)).toBeNull();
  });

  it("自走車異動時有人發送失敗：每一筆的結果各自正確，自走車的變更和取消仍然成立", async () => {
    const a01 = await lift("A-01");
    const ming = await person("王小明");
    const r = await reserve(ming, a01, "2026-12-24");
    const s = await reserve(await person("李大華"), a01, "2026-12-25");
    const t = await reserve(ming, a01, "2026-12-26");
    failPushTo(ming);

    const report = await change(admin, a01, "maintenance");

    expect(report).toMatchObject({ delivered: 1, failed: 1 });
    expect(await listed(r.id)).toEqual(["cancelled", "failed", deliveredAt]);
    expect(await listed(s.id)).toEqual(["cancelled", "sent", deliveredAt]);
    expect(await listed(t.id)).toEqual(["cancelled", "failed", deliveredAt]);
    expect((await store.lifts.findById(a01.id))?.status).toBe("maintenance");
    expect((await rules.queries.reservationList()).rows.map((row) => row.reservation.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
  });

  it.each([
    ["sent", false],
    ["failed", true],
  ] as const)("管理者自己也訂了異動的那台車時照樣發送，紀錄是 %s，不是「未發送（本人操作）」", async (expected, broken) => {
    const boss = await person("陳經理", "manager");
    const a01 = await lift("A-01");
    const r = await reserve(boss, a01);
    if (broken) failPush();

    await change(as(boss), a01, "maintenance");

    expect(pushes()).toHaveLength(broken ? 0 : 1);
    expect(await listed(r.id)).toEqual(["cancelled", expected, deliveredAt]);
  });

  it("自走車異動後存紀錄失敗：變更仍然成立，仍回報每一則真正的發送結果，列表留白", async () => {
    const a01 = await lift("A-01");
    const ming = await person("王小明");
    const r = await reserve(ming, a01, "2026-12-24");
    const s = await reserve(await person("李大華"), a01, "2026-12-25");
    failPushTo(ming);
    const broken = new Error("資料庫斷線");
    store.reservationNotifications.insert = async () => {
      throw broken;
    };

    const report = await change(admin, a01, "retired");

    expect((await store.lifts.findById(a01.id))?.status).toBe("retired");
    expect(report.results.map((x) => [x.reservationIds, x.result])).toEqual([
      [[r.id], "failed"],
      [[s.id], "sent"],
    ]);
    expect(errors.mock.calls.flat()).toContain(broken);
    expect(await listed(r.id)).toBeNull();
  });
});
