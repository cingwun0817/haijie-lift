import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "./memory-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import { withTransactionRetry } from "./transaction-retry";
import type { CommandContext, Lift, User } from "./types";
import { testSerialNumber } from "@/reservation/test-serial";

// 台灣時間 2026-12-13（日）早上 9 點
const now = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

/** mysql2 丟出的錯誤：MariaDB 的錯誤代碼在 errno */
function dbError(errno: number, code: string): Error {
  return Object.assign(new Error(code), { errno, code });
}
const deadlock = () => dbError(1213, "ER_LOCK_DEADLOCK");
const lockWaitTimeout = () => dbError(1205, "ER_LOCK_WAIT_TIMEOUT");

/**
 * 交易內的寫入全部做完、要提交時才失敗：和 MariaDB 一樣，失敗的交易整個撤回（記憶體版以快照撤回）。
 * failures 是接下來要失敗幾次；attempts 記下交易執行了幾次。
 */
function failingCommits(inner: Store) {
  const control = { failures: 0, error: deadlock, attempts: 0 };
  const store: Store = {
    ...inner,
    transaction: (fn) =>
      inner.transaction(async (tx) => {
        control.attempts++;
        const result = await fn(tx);
        if (control.failures > 0) {
          control.failures--;
          throw control.error();
        }
        return result;
      }),
  };
  return { store, control };
}

let rules: ReservationRules;
let control: ReturnType<typeof failingCommits>["control"];

beforeEach(() => {
  const failing = failingCommits(createMemoryStore());
  control = failing.control;
  rules = createReservationRules(withTransactionRetry(failing.store));
});

async function setup() {
  const site = await rules.commands.createSite(admin, { name: "北廠" });
  if (!site.ok) throw new Error("setup failed");
  const lift = await rules.commands.createLift(admin, { siteId: site.value.id, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
  if (!lift.ok) throw new Error("setup failed");
  const users: User[] = [];
  for (const name of ["王小明", "李小華"]) {
    const registered = await rules.commands.registerUser({ now }, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
    if (!registered.ok) throw new Error("setup failed");
    const activated = await rules.commands.activateUser(admin, registered.value.id);
    if (!activated.ok) throw new Error("setup failed");
    users.push(activated.value);
  }
  const reservations = [];
  for (const [i, u] of users.entries()) {
    const r = await rules.commands.reserve({ actor: { type: "user", userId: u.id }, now }, { liftId: lift.value.id, startDate: `2026-12-1${4 + i}`, endDate: `2026-12-1${4 + i}` });
    if (!r.ok) throw new Error("setup failed");
    reservations.push(r.value);
  }
  control.attempts = 0;
  return { lift: lift.value as Lift, users, reservations };
}

async function auditActions() {
  return (await rules.queries.listAuditLog()).map((e) => e.action);
}

describe("交易遇到死結或鎖等待逾時時自動重試", () => {
  it("死結後重試成功：管理者取消只寫一筆操作紀錄、只推播一次", async () => {
    const { reservations } = await setup();
    const before = await auditActions();
    control.failures = 1;

    const result = await rules.commands.adminCancelReservation(admin, reservations[0].id);

    expect(result.ok).toBe(true);
    expect(control.attempts).toBe(2);
    expect(result.ok && result.notifications.map((n) => [n.userId, n.kind])).toEqual([
      [reservations[0].userId, "reservation.cancelled_by_manager"],
    ]);
    expect(await auditActions()).toEqual(["reservation.cancelled", ...before]);
  });

  it("鎖等待逾時也重試：設成維修中的連帶取消、操作紀錄和推播都只有一份", async () => {
    const { lift, reservations } = await setup();
    const before = await auditActions();
    control.error = lockWaitTimeout;
    control.failures = 2;

    const result = await rules.commands.setLiftStatus(admin, lift.id, "maintenance");

    expect(control.attempts).toBe(3);
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.cancelled.map((c) => c.reservation.id)).toEqual(reservations.map((r) => r.id));
    expect(result.notifications.map((n) => n.userId)).toEqual(reservations.map((r) => r.userId));
    expect((await auditActions()).slice(0, 3).sort()).toEqual(["lift.maintenance_started", "reservation.cancelled", "reservation.cancelled"]);
    expect(await auditActions()).toHaveLength(before.length + 3);
  });

  it("重試 2 次仍然死結：回傳錯誤，什麼都沒有寫入", async () => {
    const { lift } = await setup();
    const before = await auditActions();
    control.failures = 3;

    await expect(rules.commands.setLiftStatus(admin, lift.id, "maintenance")).rejects.toMatchObject({ errno: 1213 });

    expect(control.attempts).toBe(3);
    expect((await rules.queries.findLift(lift.id))?.status).toBe("available");
    expect(await auditActions()).toEqual(before);
  });

  it("其他錯誤不重試", async () => {
    const { lift } = await setup();
    control.error = () => dbError(1062, "ER_DUP_ENTRY");
    control.failures = 1;

    await expect(rules.commands.setLiftStatus(admin, lift.id, "maintenance")).rejects.toMatchObject({ errno: 1062 });

    expect(control.attempts).toBe(1);
  });
});

describe("交易外讀到的預約在交易開始前剛被改派：以改派後的車為準完成", () => {
  /** 下一個交易開始前，先把預約直接改派到另一台車（模擬別的交易剛好在這段期間完成） */
  function reassignBeforeNextTransaction(inner: Store) {
    const pending: { id: number; liftId: number; siteId: number }[] = [];
    const store: Store = {
      ...inner,
      async transaction(fn) {
        const next = pending.shift();
        if (next) {
          const lift = await inner.lifts.findById(next.liftId);
          await inner.reservations.reassign(next.id, {
            liftId: next.liftId,
            siteId: next.siteId,
            liftCode: lift?.code ?? "",
            liftSerialNumber: lift?.serialNumber ?? "",
          });
        }
        return inner.transaction(fn);
      },
    };
    return { store, pending };
  }

  let raced: ReturnType<typeof reassignBeforeNextTransaction>;

  beforeEach(() => {
    raced = reassignBeforeNextTransaction(createMemoryStore());
    rules = createReservationRules(raced.store);
  });

  it("管理者取消：取消改派後的預約，操作紀錄和推播寫的是改派後的車", async () => {
    const { reservations } = await setup();
    const b = await rules.commands.createLift(admin, { siteId: (await rules.queries.listSites())[0].id, serialNumber: testSerialNumber(), code: "B-01", name: "二號車", note: "" });
    if (!b.ok) throw new Error("setup failed");
    raced.pending.push({ id: reservations[0].id, liftId: b.value.id, siteId: b.value.siteId });

    const result = await rules.commands.adminCancelReservation(admin, reservations[0].id);

    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.reservation).toMatchObject({ status: "cancelled", liftId: b.value.id });
    expect(result.notifications).toEqual([expect.objectContaining({ lift: expect.objectContaining({ id: b.value.id, serialNumber: b.value.serialNumber }) })]);
    const [entry] = await rules.queries.listAuditLog();
    expect(entry).toMatchObject({ action: "reservation.cancelled", summary: expect.objectContaining({ liftId: b.value.id }) });
  });

  it("停用使用者：改派後的預約也一併取消", async () => {
    const { users, reservations } = await setup();
    const b = await rules.commands.createLift(admin, { siteId: (await rules.queries.listSites())[0].id, serialNumber: testSerialNumber(), code: "B-01", name: "二號車", note: "" });
    if (!b.ok) throw new Error("setup failed");
    raced.pending.push({ id: reservations[0].id, liftId: b.value.id, siteId: b.value.siteId });

    const result = await rules.commands.disableUser(admin, users[0].id);

    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.cancelled.map((c) => c.reservation)).toEqual([expect.objectContaining({ id: reservations[0].id, liftId: b.value.id })]);
  });
});

describe("交易外讀到的資料在交易開始前剛被別人改掉：以鎖住後讀到的為準完成", () => {
  /** 下一個交易開始前先執行 race 一次（模擬別的交易剛好搶在前面完成） */
  function raceBeforeNextTransaction(inner: Store, race: (store: Store) => Promise<void>): Store {
    let pending: typeof race | null = race;
    return {
      ...inner,
      async transaction(fn) {
        const next = pending;
        pending = null;
        if (next) await next(inner);
        return inner.transaction(fn);
      },
    };
  }

  it("設成維修中：多了一筆別人的預約，仍然設定成功，連帶取消也包含那筆", async () => {
    const inner = createMemoryStore();
    rules = createReservationRules(inner);
    const { lift } = await setup();
    rules = createReservationRules(
      raceBeforeNextTransaction(inner, async (s) => {
        const u = await s.users.insert({ lineUserId: "U-race", name: "插隊", status: "active", role: "user", note: "", createdAt: now });
        await s.reservations.insert({ startDate: "2026-12-21", endDate: "2026-12-21", liftId: lift.id, siteId: lift.siteId, liftCode: lift.code ?? "", liftSerialNumber: lift.serialNumber, userId: u.id, createdAt: now, createdBy: { type: "user", userId: u.id } });
      }),
    );

    const result = await rules.commands.setLiftStatus(admin, lift.id, "maintenance");

    if (!result.ok) throw new Error(result.error.message);
    const all = await inner.reservations.list({ liftId: lift.id });
    expect(all).toHaveLength(3);
    expect(result.value.cancelled.map((c) => c.reservation.id).sort()).toEqual(all.map((r) => r.id).sort());
    expect(all.every((r) => r.status === "cancelled")).toBe(true);
  });

  /** 在同一個交易之外直接把車換到另一個廠區 */
  async function moveDirectly(s: Store, liftId: number, siteId: number) {
    await s.lifts.update(liftId, { siteId });
  }

  it("預約：車子剛換到別的廠區，預約記下新的廠區", async () => {
    const inner = createMemoryStore();
    rules = createReservationRules(inner);
    const { lift, users } = await setup();
    const south = await rules.commands.createSite(admin, { name: "南廠" });
    if (!south.ok) throw new Error("setup failed");
    rules = createReservationRules(raceBeforeNextTransaction(inner, (s) => moveDirectly(s, lift.id, south.value.id)));

    const result = await rules.commands.reserve({ actor: { type: "user", userId: users[0].id }, now }, { liftId: lift.id, startDate: "2026-12-20" , endDate: "2026-12-20" });

    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.siteId).toBe(south.value.id);
    const [entry] = await rules.queries.listAuditLog();
    expect(entry).toMatchObject({ action: "reservation.created", summary: expect.objectContaining({ siteId: south.value.id, siteName: "南廠" }) });
  });

  it("改派：新的車剛換到別的廠區，預約記下新車現在的廠區", async () => {
    const inner = createMemoryStore();
    rules = createReservationRules(inner);
    const { reservations } = await setup();
    const sites = await rules.queries.listSites();
    const b = await rules.commands.createLift(admin, { siteId: sites[0].id, serialNumber: testSerialNumber(), code: "B-01", name: "二號車", note: "" });
    const south = await rules.commands.createSite(admin, { name: "南廠" });
    if (!b.ok || !south.ok) throw new Error("setup failed");
    rules = createReservationRules(raceBeforeNextTransaction(inner, (s) => moveDirectly(s, b.value.id, south.value.id)));

    const result = await rules.commands.reassignReservation(admin, reservations[0].id, b.value.id);

    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.reassigned).toMatchObject({ liftId: b.value.id, siteId: south.value.id });
    expect(result.notifications).toEqual([expect.objectContaining({ to: expect.objectContaining({ id: b.value.id, siteName: "南廠" }) })]);
  });
});
