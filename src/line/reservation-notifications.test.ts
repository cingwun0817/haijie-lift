// 取消、改派的 LINE 通知發送紀錄（#170）：執行指令、送出通知之後，從預約列表的查詢看每筆預約最近一次的紀錄。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStore } from "@/reservation/memory-store";
import { createReservationRules, type ReservationRules } from "@/reservation/rules";
import type { Store } from "@/reservation/store";
import { testSerialNumber } from "@/reservation/test-serial";
import type { CommandContext, CommandResult, DateRange, Lift, Role, User } from "@/reservation/types";
import { createLineAdapter, type LineAdapter } from "./adapter";
import { createRecordingLineClient, type RecordingLineClient } from "./client";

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

  it("管理者取消自己的預約時，不送出訊息，紀錄是「未發送（本人操作）」", async () => {
    const boss = await person("陳經理", "manager");
    const r = await reserve(boss, await lift("A-01"));

    await cancel(as(boss), r.id);

    expect(client.sent).toEqual([]);
    expect(await listed(r.id)).toEqual(["cancelled", "skipped_self", now]);
  });

  it("管理者改派自己的預約其中幾天時，不送出訊息，新預約和原本的預約都是「未發送（本人操作）」", async () => {
    const boss = await person("陳經理", "manager");
    const r = await reserve(boss, await lift("A-01"), "2026-12-24", "2026-12-28");

    const { value } = await reassign(as(boss), r.id, await lift("B-02"), { from: "2026-12-25", to: "2026-12-26" });

    expect(client.sent).toEqual([]);
    expect(await listed(r.id)).toEqual(["reassigned", "skipped_self", now]);
    expect(await listed(value.reassigned.id)).toEqual(["reassigned", "skipped_self", now]);
    expect(await listed(value.split!.id)).toBeNull();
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

    it("管理者改派自己的預約仍然成立，錯誤寫進伺服器記錄", async () => {
      const boss = await person("陳經理", "manager");
      const r = await reserve(boss, await lift("A-01"));
      const b02 = await lift("B-02");

      const { value } = await reassign(as(boss), r.id, b02);

      expect(value.reassigned.liftId).toBe(b02.id);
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

      expect(await onBoard()).toEqual([
        [r.id, ["reassigned", "sent"]],
        [s.id, null],
      ]);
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
