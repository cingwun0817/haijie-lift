import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { openTestDatabase } from "@/db/test-database";
import { createMariaDbStore } from "./mariadb-store";
import { auditLogCsv } from "./audit-csv";
import { AUDIT_LOG_PAGE_SIZE, createReservationRules, type ReservationRules } from "./rules";
import type { Store } from "./store";
import type { CommandContext, Reservation, User } from "./types";
import { testSerialNumber } from "@/reservation/test-serial";

const db = openTestDatabase();
/** 並行壓力測試預設的輪數；驗收時用 STRESS_ROUNDS=500 以上跑 */
const STRESS_ROUNDS_DEFAULT = 50;
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now: new Date("2026-12-13T01:00:00Z") };
let rules: ReservationRules;
let siteId: number;

beforeEach(async () => {
  await db.reset();
  const store = createMariaDbStore(db.pool);
  siteId = (await store.sites.insert({ name: "北廠", status: "active" })).id;
  rules = createReservationRules(store);
});

afterAll(() => db.close());

describe("預約規則模組（MariaDB）", () => {
  it("同時新增同一個編號，只有一筆成功，另一筆回報編號重複", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: `車 ${i}`, note: "" })),
    );

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.error.code)).toEqual(Array(4).fill("lift_code_taken"));
    expect(await rules.queries.listLifts()).toHaveLength(1);
    expect(await rules.queries.listAuditLog()).toHaveLength(1);
  });

  it("同廠區同時新增、修正、換入同一個出廠序號，只有一筆成功，其他回報出廠序號重複", async () => {
    const south = await rules.commands.createSite(admin, { name: "南廠" });
    if (!south.ok) throw new Error("setup failed");
    const correcting = await rules.commands.createLift(admin, { siteId, serialNumber: "TEMP-1", code: "A-09", name: "修正", note: "" });
    const moving = await rules.commands.createLift(admin, { siteId: south.value.id, serialNumber: "SN-9", code: "S-01", name: "換入", note: "" });
    if (!correcting.ok || !moving.ok) throw new Error("setup failed");

    const results = await Promise.all([
      ...Array.from({ length: 3 }, (_, i) => rules.commands.createLift(admin, { siteId, serialNumber: "SN-9", code: `A-0${i + 1}`, name: `車 ${i}`, note: "" })),
      rules.commands.correctLiftSerialNumber(admin, correcting.value.id, "SN-9"),
      rules.commands.moveLift(admin, moving.value.id, { siteId }),
    ]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual(
      Array(4).fill({ ok: false, error: { code: "lift_serial_taken", message: "北廠已經有出廠序號「SN-9」的自走車" } }),
    );
    expect((await rules.queries.listLifts()).filter((l) => l.siteId === siteId && l.serialNumber === "SN-9")).toHaveLength(1);
  });

  it("新增與修改的操作紀錄寫入資料庫並可讀回", async () => {
    const created = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
    if (!created.ok) throw new Error("setup failed");
    await rules.commands.updateLift(admin, created.value.id, { name: "一號車", note: "新備註" });

    expect((await rules.queries.listAuditLog()).map((e) => e.action)).toEqual(["lift.updated", "lift.created"]);
  });

  it("兩人同時預約同一台車同一天，只有一人成功，另一人收到原因", async () => {
    const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
    if (!lift.ok) throw new Error("setup failed");
    const users = [];
    for (const name of ["王小明", "李小華", "陳大文", "林小美"]) {
      const registered = await rules.commands.registerUser(admin, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
      if (!registered.ok) throw new Error("setup failed");
      await rules.commands.activateUser(admin, registered.value.id);
      users.push(registered.value);
    }

    const results = await Promise.all(
      users.map((u) =>
        rules.commands.reserve({ actor: { type: "user", userId: u.id }, now: admin.now }, { liftId: lift.value.id, startDate: "2026-12-14" , endDate: "2026-12-14" }),
      ),
    );

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.error.code)).toEqual(Array(3).fill("lift_taken"));
    const [day] = await rules.queries.dayStatus("2026-12-14");
    expect(day.state).toBe("reserved");
    expect((await rules.queries.listAuditLog()).filter((e) => e.action === "reservation.created")).toHaveLength(1);
  });

  it("同一人同時預約同一天的兩台車，兩筆都成立", async () => {
    const a = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
    const b = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "B-01", name: "二號車", note: "" });
    const registered = await rules.commands.registerUser(admin, { lineUserId: "U1", name: "王小明", phone: "0912345678", trade: "partition" });
    if (!a.ok || !b.ok || !registered.ok) throw new Error("setup failed");
    await rules.commands.activateUser(admin, registered.value.id);
    const ctx: CommandContext = { actor: { type: "user", userId: registered.value.id }, now: admin.now };

    const results = await Promise.all([
      rules.commands.reserve(ctx, { liftId: a.value.id, startDate: "2026-12-14", endDate: "2026-12-14" }),
      rules.commands.reserve(ctx, { liftId: b.value.id, startDate: "2026-12-14", endDate: "2026-12-14" }),
    ]);

    expect(results.filter((r) => r.ok)).toHaveLength(2);
  });

  it("日期以台灣時間的日期存放，讀回不受時區影響", async () => {
    const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
    const registered = await rules.commands.registerUser(admin, { lineUserId: "U1", name: "王小明", phone: "0912345678", trade: "partition" });
    if (!lift.ok || !registered.ok) throw new Error("setup failed");
    await rules.commands.activateUser(admin, registered.value.id);
    const ctx: CommandContext = { actor: { type: "user", userId: registered.value.id }, now: admin.now };

    await rules.commands.reserve(ctx, { liftId: lift.value.id, startDate: "2026-12-26", endDate: "2026-12-26" });

    const board = await rules.queries.board(admin.now);
    expect(board.rows[0].cells.find((c) => c.date === "2026-12-26")?.reservation?.userName).toBe("王小明");
  });

  it("同時取消同一筆預約兩次，只有一次成功，只寫一筆操作紀錄；取消後別人能預約那台自走車", async () => {
    const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
    const ming = await rules.commands.registerUser(admin, { lineUserId: "U1", name: "王小明", phone: "0912345678", trade: "partition" });
    const hua = await rules.commands.registerUser(admin, { lineUserId: "U2", name: "李小華", phone: "0912345678", trade: "partition" });
    if (!lift.ok || !ming.ok || !hua.ok) throw new Error("setup failed");
    await rules.commands.activateUser(admin, ming.value.id);
    await rules.commands.activateUser(admin, hua.value.id);
    const asMing: CommandContext = { actor: { type: "user", userId: ming.value.id }, now: admin.now };
    const reserved = await rules.commands.reserve(asMing, { liftId: lift.value.id, startDate: "2026-12-14", endDate: "2026-12-14" });
    if (!reserved.ok) throw new Error("setup failed");

    const results = await Promise.all([
      rules.commands.cancelReservation(asMing, reserved.value.id),
      rules.commands.cancelReservation(asMing, reserved.value.id),
    ]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, error: expect.objectContaining({ code: "reservation_not_active" }) });
    expect((await rules.queries.listAuditLog()).filter((e) => e.action === "reservation.cancelled")).toHaveLength(1);
    const asHua: CommandContext = { actor: { type: "user", userId: hua.value.id }, now: admin.now };
    expect((await rules.commands.reserve(asHua, { liftId: lift.value.id, startDate: "2026-12-14", endDate: "2026-12-14" })).ok).toBe(true);
  });

  it("提交時遇到死結：整個交易撤回後重試，只取消一次、只寫一筆操作紀錄、只推播一次", async () => {
    const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
    const ming = await rules.commands.registerUser(admin, { lineUserId: "U1", name: "王小明", phone: "0912345678", trade: "partition" });
    if (!lift.ok || !ming.ok) throw new Error("setup failed");
    await rules.commands.activateUser(admin, ming.value.id);
    const reserved = await rules.commands.adminReserve(admin, { userId: ming.value.id, liftId: lift.value.id, startDate: "2026-12-14", endDate: "2026-12-14" });
    if (!reserved.ok) throw new Error("setup failed");
    // 連線池的第一次提交改成丟出死結（還沒提交，交易由儲存撤回）
    let deadlocks = 1;
    const pool = new Proxy(db.pool, {
      get(target, prop) {
        if (prop === "getConnection") {
          return async () => {
            const conn = await target.getConnection();
            const commit = conn.commit.bind(conn);
            return Object.assign(conn, {
              commit: async () => {
                if (deadlocks-- > 0) throw Object.assign(new Error("Deadlock found"), { errno: 1213, code: "ER_LOCK_DEADLOCK" });
                return commit();
              },
            });
          };
        }
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const auditBefore = (await rules.queries.listAuditLog()).length;

    const result = await createReservationRules(createMariaDbStore(pool)).commands.adminCancelReservation(admin, reserved.value.id);

    expect(deadlocks).toBe(-1);
    expect(result.ok && result.notifications.map((n) => n.kind)).toEqual(["reservation.cancelled_by_manager"]);
    const log = await rules.queries.listAuditLog();
    expect(log).toHaveLength(auditBefore + 1);
    expect(log[0].action).toBe("reservation.cancelled");
    expect((await createMariaDbStore(db.pool).reservations.findById(reserved.value.id))?.status).toBe("cancelled");
  });

  it("調整角色後立刻生效，操作紀錄的角色與管道寫入資料庫並可讀回", async () => {
    const boss = await rules.commands.registerUser(admin, { lineUserId: "U1", name: "老闆", phone: "0912345678", trade: "partition" });
    const ming = await rules.commands.registerUser(admin, { lineUserId: "U2", name: "王小明", phone: "0912345678", trade: "partition" });
    if (!boss.ok || !ming.ok) throw new Error("setup failed");
    await rules.commands.activateUser(admin, boss.value.id);
    await rules.commands.changeUserRole(admin, boss.value.id, "super_manager");
    const asBoss: CommandContext = { actor: { type: "user", userId: boss.value.id }, channel: "platform", now: admin.now };

    const changed = await rules.commands.changeUserRole(asBoss, ming.value.id, "manager");

    expect(changed.ok && changed.value.role).toBe("manager");
    expect((await rules.queries.findUser(ming.value.id))?.role).toBe("manager");
    expect((await rules.queries.listAuditLog()).slice(0, 2)).toEqual([
      expect.objectContaining({ action: "user.role_changed", actor: asBoss.actor, actorRole: "super_manager", channel: "platform" }),
      expect.objectContaining({ action: "user.role_changed", actor: admin.actor, actorRole: "system_admin", channel: "platform" }),
    ]);
    expect((await rules.commands.changeUserRole(asBoss, boss.value.id, "user")).ok).toBe(false);
  });

  it("系統管理員把最高管理者降為使用者，角色寫入資料庫並留下操作紀錄", async () => {
    const boss = await rules.commands.registerUser(admin, { lineUserId: "U1", name: "老闆", phone: "0912345678", trade: "partition" });
    if (!boss.ok) throw new Error("setup failed");
    await rules.commands.activateUser(admin, boss.value.id);
    await rules.commands.changeUserRole(admin, boss.value.id, "super_manager");

    const changed = await rules.commands.changeUserRole(admin, boss.value.id, "user");

    expect(changed.ok && changed.value.role).toBe("user");
    expect((await createMariaDbStore(db.pool).users.findById(boss.value.id))?.role).toBe("user");
    expect((await rules.queries.listAuditLog())[0]).toMatchObject({
      action: "user.role_changed",
      actorRole: "system_admin",
      target: { type: "user", id: boss.value.id },
      summary: { name: "老闆", before: "super_manager", after: "user" },
    });
  });

  describe("維修中與除役", () => {
    async function activeUsers(names: string[]): Promise<User[]> {
      const users = [];
      for (const name of names) {
        const registered = await rules.commands.registerUser(admin, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
        if (!registered.ok) throw new Error("setup failed");
        await rules.commands.activateUser(admin, registered.value.id);
        users.push(registered.value);
      }
      return users;
    }
    const as = (u: User): CommandContext => ({ actor: { type: "user", userId: u.id }, now: admin.now });

    it("連帶取消在同一個交易中完成：中途失敗時，狀態、預約和操作紀錄全部撤回", async () => {
      const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
      if (!lift.ok) throw new Error("setup failed");
      const users = await activeUsers(["王小明", "李小華", "陳大文"]);
      for (const [i, u] of users.entries()) {
        const r = await rules.commands.reserve(as(u), { liftId: lift.value.id, startDate: `2026-12-1${4 + i}`, endDate: `2026-12-1${4 + i}` });
        if (!r.ok) throw new Error("setup failed");
      }
      const auditBefore = (await rules.queries.listAuditLog()).length;
      // 第二筆取消寫入資料庫之後才失敗
      const real = createMariaDbStore(db.pool);
      let cancels = 0;
      const failing: Store = {
        ...real,
        transaction: (fn) =>
          real.transaction((tx) =>
            fn({
              ...tx,
              reservations: {
                ...tx.reservations,
                async cancelDays(id, range, c) {
                  const done = await tx.reservations.cancelDays(id, range, c);
                  if (++cancels === 2) throw new Error("boom");
                  return done;
                },
              },
            }),
          ),
      };

      await expect(createReservationRules(failing).commands.setLiftStatus(admin, lift.value.id, "maintenance")).rejects.toThrow("boom");

      expect(cancels).toBe(2);
      expect((await rules.queries.findLift(lift.value.id))?.status).toBe("available");
      expect(await createMariaDbStore(db.pool).reservations.listActiveDays({ from: "2026-12-13", to: "2026-12-31" })).toHaveLength(3);
      expect(await rules.queries.listAuditLog()).toHaveLength(auditBefore);
    });

    it("設成維修中後，取消、狀態和操作紀錄都寫入資料庫並可讀回", async () => {
      const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
      if (!lift.ok) throw new Error("setup failed");
      const [ming] = await activeUsers(["王小明"]);
      const r = await rules.commands.reserve(as(ming), { liftId: lift.value.id, startDate: "2026-12-14", endDate: "2026-12-14" });
      if (!r.ok) throw new Error("setup failed");

      const result = await rules.commands.setLiftStatus(admin, lift.value.id, "maintenance");

      expect(result.ok && result.value.cancelled.map((c) => [c.reservation.id, c.reservation.userName])).toEqual([[r.value.id, "王小明"]]);
      expect(await createMariaDbStore(db.pool).reservations.findById(r.value.id)).toEqual(
        expect.objectContaining({ status: "cancelled", cancelledBy: { type: "admin", adminId: 1 } }),
      );
      expect((await rules.queries.listAuditLog()).slice(0, 2).map((e) => e.action).sort()).toEqual([
        "lift.maintenance_started",
        "reservation.cancelled",
      ]);
      expect((await rules.queries.dayStatus("2026-12-14"))[0].state).toBe("maintenance");
    });

    it("同時預約和設成維修中：之後不會留下這台車今天以後的有效預約", async () => {
      const users = await activeUsers(["王小明", "李小華", "陳大文", "林小美", "張阿龍", "黃小玲"]);
      for (let round = 0; round < 5; round++) {
        const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: `R-${round}`, name: "車", note: "" });
        if (!lift.ok) throw new Error("setup failed");

        const [change, ...reserves] = await Promise.all([
          rules.commands.setLiftStatus(admin, lift.value.id, "maintenance"),
          ...users.map((u, i) => rules.commands.reserve(as(u), { liftId: lift.value.id, startDate: `2026-12-${14 + i}`, endDate: `2026-12-${14 + i}` })),
        ]);

        if (!change.ok) throw new Error(change.error.message);
        const succeeded = reserves.flatMap((r) => (r.ok ? [r.value.id] : []));
        // 先成立的預約都被連帶取消；晚到的預約被擋下，原因是維修中
        expect(change.value.cancelled.map((c) => c.reservation.id).sort()).toEqual(succeeded.sort());
        for (const r of reserves) if (!r.ok) expect(r.error.code).toBe("lift_unavailable");
        const active = await createMariaDbStore(db.pool).reservations.listActiveDays({ from: "2026-12-13", to: "2026-12-31" });
        expect(active.filter((r) => r.liftId === lift.value.id)).toEqual([]);
        await rules.commands.setLiftStatus(admin, lift.value.id, "retired");
      }
    });

    it("使用者同時取消自己的預約時，每筆預約只被取消一次，不會出錯", async () => {
      const users = await activeUsers(["王小明", "李小華", "陳大文", "林小美"]);
      const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });
      if (!lift.ok) throw new Error("setup failed");
      const reservations: Reservation[] = [];
      for (const [i, u] of users.entries()) {
        const r = await rules.commands.reserve(as(u), { liftId: lift.value.id, startDate: `2026-12-${14 + i}`, endDate: `2026-12-${14 + i}` });
        if (!r.ok) throw new Error("setup failed");
        reservations.push(r.value);
      }

      const [change, ...cancels] = await Promise.all([
        rules.commands.setLiftStatus(admin, lift.value.id, "maintenance"),
        ...users.map((u, i) => rules.commands.cancelReservation(as(u), reservations[i].id)),
      ]);

      if (!change.ok) throw new Error(change.error.message);
      const byUser = cancels.filter((c) => c.ok).length;
      expect(change.value.cancelled.length + byUser).toBe(4);
      for (const c of cancels) if (!c.ok) expect(c.error.code).toBe("reservation_not_active");
      const log = await rules.queries.listAuditLog();
      expect(log.filter((e) => e.action === "reservation.cancelled")).toHaveLength(4);
    });
  });

  describe("鎖順序壓力測試（輪數預設 STRESS_ROUNDS_DEFAULT，可用環境變數 STRESS_ROUNDS 調高）", () => {
    const rounds = Number(process.env.STRESS_ROUNDS ?? STRESS_ROUNDS_DEFAULT);
    const timeout = 60_000 + rounds * 200;

    // 關掉死結重試：只靠上鎖順序也不能出錯，重試不會掩蓋順序的問題
    beforeEach(() => {
      rules = createReservationRules(createMariaDbStore(db.pool, { transactionRetries: 0 }));
    });

    async function activeUsers(prefix: string, n: number): Promise<User[]> {
      const users = [];
      for (let i = 0; i < n; i++) {
        const registered = await rules.commands.registerUser(admin, { lineUserId: `U-${prefix}-${i}`, name: `${prefix}${i}`, phone: "0912345678", trade: "partition" });
        if (!registered.ok) throw new Error("setup failed");
        await rules.commands.activateUser(admin, registered.value.id);
        users.push(registered.value);
      }
      return users;
    }

    it(
      "6 位使用者搶同一台車、管理者同時設成維修中／除役：管理者每輪都成功，先成立的預約都被連帶取消",
      async () => {
        const users = await activeUsers("搶車", 6);
        const failures: string[] = [];

        for (let i = 0; i < rounds; i++) {
          const status = i % 2 === 0 ? "maintenance" : "retired";
          const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: `H-${i}`, name: "車", note: "" });
          if (!lift.ok) throw new Error(lift.error.message);

          const [change, ...reserves] = await Promise.allSettled([
            rules.commands.setLiftStatus(admin, lift.value.id, status),
            ...users.map((u, d) =>
              rules.commands.reserve({ actor: { type: "user", userId: u.id }, now: admin.now }, { liftId: lift.value.id, startDate: `2026-12-${14 + d}`, endDate: `2026-12-${14 + d}` }),
            ),
          ]);

          if (change.status === "rejected") failures.push(`第 ${i} 輪${status}：${change.reason}`);
          else if (!change.value.ok) failures.push(`第 ${i} 輪${status}：${change.value.error.message}`);
          for (const r of reserves) {
            if (r.status === "rejected") failures.push(`第 ${i} 輪預約：${r.reason}`);
            else if (!r.value.ok && r.value.error.code !== "lift_unavailable") failures.push(`第 ${i} 輪預約：${r.value.error.message}`);
          }
          if (change.status === "fulfilled" && change.value.ok) {
            const succeeded = reserves.flatMap((r) => (r.status === "fulfilled" && r.value.ok ? [r.value.value.id] : []));
            const cancelled = change.value.value.cancelled.map((c) => c.reservation.id);
            if (cancelled.sort().join() !== succeeded.sort().join()) failures.push(`第 ${i} 輪：連帶取消 ${cancelled}，成立的預約 ${succeeded}`);
          }
          if (status === "maintenance") await rules.commands.setLiftStatus(admin, lift.value.id, "retired");
        }

        expect(failures).toEqual([]);
      },
      timeout,
    );

    it(
      "使用者同時預約 6 台車、管理者同時停用他：管理者每輪都成功，先成立的預約都被連帶取消",
      async () => {
        const liftIds: number[] = [];
        for (let i = 0; i < 6; i++) {
          const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: `D-${i}`, name: "車", note: "" });
          if (!lift.ok) throw new Error("setup failed");
          liftIds.push(lift.value.id);
        }
        const failures: string[] = [];

        for (let i = 0; i < rounds; i++) {
          const [ming] = await activeUsers(`停用${i}-`, 1);
          const as: CommandContext = { actor: { type: "user", userId: ming.id }, now: admin.now };

          const [change, ...reserves] = await Promise.allSettled([
            rules.commands.disableUser(admin, ming.id),
            ...liftIds.map((liftId, d) => rules.commands.reserve(as, { liftId, startDate: `2026-12-${14 + d}`, endDate: `2026-12-${14 + d}` })),
          ]);

          if (change.status === "rejected") failures.push(`第 ${i} 輪停用：${change.reason}`);
          else if (!change.value.ok) failures.push(`第 ${i} 輪停用：${change.value.error.message}`);
          for (const r of reserves) {
            if (r.status === "rejected") failures.push(`第 ${i} 輪預約：${r.reason}`);
            else if (!r.value.ok && r.value.error.code !== "user_not_active") failures.push(`第 ${i} 輪預約：${r.value.error.message}`);
          }
          if (change.status === "fulfilled" && change.value.ok) {
            const succeeded = reserves.flatMap((r) => (r.status === "fulfilled" && r.value.ok ? [r.value.value.id] : []));
            const cancelled = change.value.value.cancelled.map((c) => c.reservation.id);
            if (cancelled.sort().join() !== succeeded.sort().join()) failures.push(`第 ${i} 輪：連帶取消 ${cancelled}，成立的預約 ${succeeded}`);
          }
        }

        expect(failures).toEqual([]);
      },
      timeout,
    );

    it(
      "使用者取消和同一台車設成維修中／除役同時發生：每輪都不會出錯，預約只被取消一次",
      async () => {
        const registered = await rules.commands.registerUser(admin, { lineUserId: "U-ming", name: "王小明", phone: "0912345678", trade: "partition" });
        if (!registered.ok) throw new Error("setup failed");
        await rules.commands.activateUser(admin, registered.value.id);
        const asMing: CommandContext = { actor: { type: "user", userId: registered.value.id }, now: admin.now };
        const failures: string[] = [];

        for (let i = 0; i < rounds; i++) {
          const status = i % 2 === 0 ? "maintenance" : "retired";
          const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: `S-${i}`, name: "車", note: "" });
          if (!lift.ok) throw new Error(lift.error.message);
          const reserved = await rules.commands.reserve(asMing, { liftId: lift.value.id, startDate: "2026-12-14", endDate: "2026-12-14" });
          if (!reserved.ok) throw new Error(reserved.error.message);

          const [cancelled, changed] = await Promise.allSettled([
            rules.commands.cancelReservation(asMing, reserved.value.id),
            rules.commands.setLiftStatus(admin, lift.value.id, status),
          ]);

          if (cancelled.status === "rejected") failures.push(`第 ${i} 輪取消：${cancelled.reason}`);
          if (changed.status === "rejected") failures.push(`第 ${i} 輪${status}：${changed.reason}`);
          if (cancelled.status === "fulfilled" && changed.status === "fulfilled") {
            if (!changed.value.ok) failures.push(`第 ${i} 輪${status}：${changed.value.error.message}`);
            const byLift = changed.value.ok ? changed.value.value.cancelled.length : 0;
            const byUser = cancelled.value.ok ? 1 : 0;
            if (byLift + byUser !== 1) failures.push(`第 ${i} 輪取消了 ${byLift + byUser} 次`);
            if (!cancelled.value.ok && cancelled.value.error.code !== "reservation_not_active") {
              failures.push(`第 ${i} 輪取消：${cancelled.value.error.message}`);
            }
          }
          // 維修中的車也除役，騰出廠區的名額
          if (status === "maintenance") await rules.commands.setLiftStatus(admin, lift.value.id, "retired");
        }

        expect(failures).toEqual([]);
        const log = await rules.queries.listAuditLog();
        expect(log.filter((e) => e.action === "reservation.cancelled")).toHaveLength(rounds);
      },
      timeout,
    );

    it(
      "使用者取消自己在兩台車上的預約和管理者停用他同時發生：每輪都不會出錯，每筆預約只被取消一次",
      async () => {
        const liftIds: number[] = [];
        for (const code of ["A-01", "A-02"]) {
          const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code, name: "車", note: "" });
          if (!lift.ok) throw new Error("setup failed");
          liftIds.push(lift.value.id);
        }
        const failures: string[] = [];
        let cancelledTotal = 0;

        for (let i = 0; i < rounds; i++) {
          const registered = await rules.commands.registerUser(admin, { lineUserId: `U-${i}`, name: `使用者${i}`, phone: "0912345678", trade: "partition" });
          if (!registered.ok) throw new Error(registered.error.message);
          await rules.commands.activateUser(admin, registered.value.id);
          const as: CommandContext = { actor: { type: "user", userId: registered.value.id }, now: admin.now };
          const reservations: Reservation[] = [];
          for (const [d, liftId] of liftIds.entries()) {
            // 每輪用不同的日期，前幾輪取消的預約不會擋到
            const date = new Date(Date.UTC(2026, 11, 14 + (i % 300) + d * 300)).toISOString().slice(0, 10);
            const r = await rules.commands.adminReserve(admin, { userId: registered.value.id, liftId, startDate: date, endDate: date });
            if (!r.ok) throw new Error(r.error.message);
            reservations.push(r.value);
          }

          const [disabled, ...cancels] = await Promise.allSettled([
            rules.commands.disableUser(admin, registered.value.id),
            ...reservations.map((r) => rules.commands.adminCancelReservation(admin, r.id)),
            rules.commands.cancelReservation(as, reservations[0].id),
          ]);

          if (disabled.status === "rejected") failures.push(`第 ${i} 輪停用：${disabled.reason}`);
          else if (!disabled.value.ok) failures.push(`第 ${i} 輪停用：${disabled.value.error.message}`);
          else cancelledTotal += disabled.value.value.cancelled.length;
          for (const c of cancels) {
            if (c.status === "rejected") failures.push(`第 ${i} 輪取消：${c.reason}`);
            else if (c.value.ok) cancelledTotal++;
            else if (!["reservation_not_active", "cancel_deadline_passed"].includes(c.value.error.code)) {
              failures.push(`第 ${i} 輪取消：${c.value.error.message}`);
            }
          }
        }

        expect(failures).toEqual([]);
        expect(cancelledTotal).toBe(rounds * 2);
        const log = await rules.queries.listAuditLog();
        expect(log.filter((e) => e.action === "reservation.cancelled")).toHaveLength(rounds * 2);
      },
      timeout,
    );

    it(
      "管理者改派到某台車、同時那台車設成維修中／除役、使用者也同時取消：每輪都不會出錯，不會留下那台車的有效預約",
      async () => {
        const registered = await rules.commands.registerUser(admin, { lineUserId: "U-ming", name: "王小明", phone: "0912345678", trade: "partition" });
        if (!registered.ok) throw new Error("setup failed");
        await rules.commands.activateUser(admin, registered.value.id);
        const asMing: CommandContext = { actor: { type: "user", userId: registered.value.id }, now: admin.now };
        const from = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "FROM", name: "車", note: "" });
        if (!from.ok) throw new Error("setup failed");
        const failures: string[] = [];
        const expected = ["reservation_not_active", "reservation_reassigned", "lift_unavailable"];

        for (let i = 0; i < rounds; i++) {
          const status = i % 2 === 0 ? "maintenance" : "retired";
          const target = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: `T-${i}`, name: "車", note: "" });
          if (!target.ok) throw new Error(target.error.message);
          const date = new Date(Date.UTC(2026, 11, 14 + (i % 300))).toISOString().slice(0, 10);
          const reserved = await rules.commands.adminReserve(admin, { userId: registered.value.id, liftId: from.value.id, startDate: date, endDate: date });
          if (!reserved.ok) throw new Error(reserved.error.message);

          const results = await Promise.allSettled([
            rules.commands.reassignReservation(admin, reserved.value.id, target.value.id),
            rules.commands.setLiftStatus(admin, target.value.id, status),
            rules.commands.cancelReservation(asMing, reserved.value.id, from.value.id),
          ]);

          for (const r of results) {
            if (r.status === "rejected") failures.push(`第 ${i} 輪：${r.reason}`);
            else if (!r.value.ok && !expected.includes(r.value.error.code)) failures.push(`第 ${i} 輪：${r.value.error.message}`);
          }
          const active = await createMariaDbStore(db.pool).reservations.listActiveDays({ from: date, to: date });
          if (active.some((r) => r.liftId === target.value.id)) failures.push(`第 ${i} 輪：${status}的車還有有效預約`);
          // 還有效（被改派又被連帶取消之外的情況）就取消，下一輪同一天可以再預約
          if (active.some((r) => r.reservationId === reserved.value.id)) await rules.commands.adminCancelReservation(admin, reserved.value.id);
          if (status === "maintenance") await rules.commands.setLiftStatus(admin, target.value.id, "retired");
        }

        expect(failures).toEqual([]);
        // 每輪的預約最後都剛好被取消一次（使用者取消、連帶取消或上面補的取消）
        const log = await rules.queries.listAuditLog();
        expect(log.filter((e) => e.action === "reservation.cancelled")).toHaveLength(rounds);
      },
      timeout,
    );
  });

  describe("改派剛提交時，設成維修中和取消交錯上鎖（關掉死結重試，固定交錯的順序，#285）", () => {
    /** 可以從外面打開的閘門 */
    function gate() {
      let open!: () => void;
      const opened = new Promise<void>((resolve) => (open = resolve));
      return { open, opened };
    }
    type Hooks = { begin?: () => Promise<void>; userLocked?: () => void; beforeReservationLock?: () => Promise<void>; reservationLocked?: () => Promise<void>; liftLocked?: () => void; beforeUserLock?: () => Promise<void>; beforeDaysLock?: () => Promise<void>; daysLocked?: () => void };
    /** 在交易的上鎖前後插入閘門的規則模組；不重試死結 */
    function hooked(h: Hooks): ReservationRules {
      const store = createMariaDbStore(db.pool, { transactionRetries: 0 });
      return createReservationRules({
        ...store,
        async transaction(fn) {
          await h.begin?.();
          return store.transaction((tx) =>
            fn({
              ...tx,
              lifts: { ...tx.lifts, lock: async (id) => { const r = await tx.lifts.lock(id); h.liftLocked?.(); return r; } },
              users: { ...tx.users, lock: async (id) => { await h.beforeUserLock?.(); const r = await tx.users.lock(id); h.userLocked?.(); return r; } },
              reservations: {
                ...tx.reservations,
                lock: async (id) => { await h.beforeReservationLock?.(); const r = await tx.reservations.lock(id); await h.reservationLocked?.(); return r; },
                lockActiveDaysForLift: async (id, from) => { await h.beforeDaysLock?.(); const r = await tx.reservations.lockActiveDaysForLift(id, from); h.daysLocked?.(); return r; },
              },
            }),
          );
        },
      });
    }
    async function setup() {
      const registered = await rules.commands.registerUser(admin, { lineUserId: "U-ming", name: "王小明", phone: "0912345678", trade: "partition" });
      if (!registered.ok) throw new Error("setup failed");
      await rules.commands.activateUser(admin, registered.value.id);
      const ids: number[] = [];
      for (const code of ["FROM", "TO"]) {
        const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code, name: "車", note: "" });
        if (!lift.ok) throw new Error("setup failed");
        ids.push(lift.value.id);
      }
      const reserved = await rules.commands.adminReserve(admin, { userId: registered.value.id, liftId: ids[0], startDate: "2026-12-20", endDate: "2026-12-20" });
      if (!reserved.ok) throw new Error("setup failed");
      return { userId: registered.value.id, from: ids[0], to: ids[1], id: reserved.value.id };
    }

    it("設成維修中的上鎖計畫在改派之前讀好：不會死結，改派過來的預約被連帶取消", async () => {
      const { userId, from, to, id } = await setup();
      const [statusPlanned, cancelPlanned, reassigned, userLocked, daysLocked] = [gate(), gate(), gate(), gate(), gate()];
      const status = hooked({
        begin: async () => { statusPlanned.open(); await reassigned.opened; },
        beforeDaysLock: () => userLocked.opened,
        daysLocked: daysLocked.open,
      }).commands.setLiftStatus(admin, to, "maintenance");
      const cancel = hooked({
        begin: async () => { cancelPlanned.open(); await reassigned.opened; },
        userLocked: userLocked.open,
        beforeReservationLock: () => daysLocked.opened,
      }).commands.cancelReservation({ actor: { type: "user", userId }, now: admin.now }, id, from);
      const both = Promise.allSettled([status, cancel]);
      await Promise.all([statusPlanned.opened, cancelPlanned.opened]);
      const moved = await rules.commands.reassignReservation(admin, id, to);
      expect(moved.ok).toBe(true);
      reassigned.open();

      const [changed, cancelled] = await both;

      expect(changed).toMatchObject({ status: "fulfilled", value: { ok: true, value: { cancelled: [{ reservation: { id } }] } } });
      expect(cancelled).toMatchObject({ status: "fulfilled", value: { ok: false, error: { code: "reservation_reassigned" } } });
    });

    it("管理者取消的上鎖計畫在改派之前讀好：不會死結，預約只被取消一次", async () => {
      const { to, id } = await setup();
      const [cancelPlanned, reassigned, userLocked, liftLocked] = [gate(), gate(), gate(), gate()];
      const cancel = hooked({
        begin: async () => { cancelPlanned.open(); await reassigned.opened; },
        userLocked: userLocked.open,
        reservationLocked: () => liftLocked.opened,
      }).commands.adminCancelReservation(admin, id);
      const settledCancel = Promise.allSettled([cancel]);
      await cancelPlanned.opened;
      const moved = await rules.commands.reassignReservation(admin, id, to);
      expect(moved.ok).toBe(true);
      // 設成維修中在改派之後才讀計畫：先鎖車，等取消鎖住使用者之後再鎖使用者
      const status = hooked({ liftLocked: liftLocked.open, beforeUserLock: () => userLocked.opened }).commands.setLiftStatus(admin, to, "maintenance");
      const settledStatus = Promise.allSettled([status]);
      await liftLocked.opened;
      reassigned.open();

      const [[cancelled], [changed]] = await Promise.all([settledCancel, settledStatus]);

      expect([cancelled.status, changed.status]).toEqual(["fulfilled", "fulfilled"]);
      expect(changed).toMatchObject({ value: { ok: true } });
      expect(await rules.queries.listAuditLog({ action: "reservation.cancelled" })).toHaveLength(1);
      expect(await createMariaDbStore(db.pool).reservations.findById(id)).toMatchObject({ status: "cancelled", liftId: to });
    });
  });

  it("首次加入依序存名字、電話，選工種後建立使用者並刪除草稿；電話和工種寫入資料庫", async () => {
    const ctx = { now: admin.now };
    await rules.commands.saveRegistrationName(ctx, { lineUserId: "U1", name: "王小明" });
    await rules.commands.saveRegistrationPhone(ctx, { lineUserId: "U1", phone: "0912-345-678" });
    const draft = await rules.queries.findRegistrationDraft("U1");
    expect(draft).toEqual({ lineUserId: "U1", name: "王小明", phone: "0912345678", updatedAt: admin.now });

    const registered = await rules.commands.registerUser(ctx, { lineUserId: "U1", name: draft!.name, phone: draft!.phone!, trade: "grouting" });

    expect(registered.ok).toBe(true);
    expect(await rules.queries.findRegistrationDraft("U1")).toBeNull();
    expect(await rules.queries.findUserByLineUserId("U1")).toEqual(
      expect.objectContaining({ phone: "0912345678", trade: "grouting", status: "pending" }),
    );
    expect((await rules.queries.listAuditLog())[0]).toEqual(
      expect.objectContaining({ action: "user.registered", summary: { name: "王小明", phone: "0912345678", trade: "grouting" } }),
    );
  });

  it("既有的使用者沒有電話和工種（NULL），補填後寫入資料庫", async () => {
    await db.pool.query(
      "INSERT INTO users (line_user_id, name, status, note, created_at) VALUES ('U-old', '老鳥', 'active', '', ?)",
      [admin.now],
    );
    const legacy = await rules.queries.findUserByLineUserId("U-old");
    expect(legacy).toEqual(expect.objectContaining({ phone: null, trade: null }));
    const asLegacy: CommandContext = { actor: { type: "user", userId: legacy!.id }, now: admin.now };

    await rules.commands.fillProfile(asLegacy, { phone: "0223456789" });
    await rules.commands.fillProfile(asLegacy, { trade: "square_tube" });

    expect(await rules.queries.findUser(legacy!.id)).toEqual(
      expect.objectContaining({ phone: "0223456789", trade: "square_tube" }),
    );
  });

  it("同時把兩台同編號的車換到同一個廠區，只有一台成功，另一台回報編號重複", async () => {
    const south = await rules.commands.createSite(admin, { name: "南廠" });
    const east = await rules.commands.createSite(admin, { name: "東廠" });
    if (!south.ok || !east.ok) throw new Error("setup failed");
    const a = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "A-01", name: "北廠一號", note: "" });
    const b = await rules.commands.createLift(admin, { siteId: east.value.id, serialNumber: testSerialNumber(), code: "A-01", name: "東廠一號", note: "" });
    if (!a.ok || !b.ok) throw new Error("setup failed");

    const results = await Promise.all([
      // 換廠區時舊車號會清空；兩台都同時填新車號 A-01，才會在南廠搶同一個車號
      rules.commands.moveLift(admin, a.value.id, { siteId: south.value.id, code: "A-01" }),
      rules.commands.moveLift(admin, b.value.id, { siteId: south.value.id, code: "A-01" }),
    ]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, error: expect.objectContaining({ code: "lift_code_taken" }) });
    expect((await rules.queries.listLifts()).filter((l) => l.siteId === south.value.id)).toHaveLength(1);
    expect((await rules.queries.listAuditLog()).filter((e) => e.action === "lift.moved")).toHaveLength(1);
  });

  describe("每個廠區未除役的自走車最多 30 台（同時操作）", () => {
    /** 某個廠區未除役的車數 */
    async function activeIn(id: number): Promise<number> {
      return (await rules.queries.listLifts()).filter((l) => l.siteId === id && l.status !== "retired").length;
    }

    it("廠區已有 28 台時同時新增 5 台：只有 2 台成功，其他回報廠區已滿，不會超過 30 台", async () => {
      for (let i = 1; i <= 28; i++) {
        const created = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: `A-${i}`, name: "車", note: "" });
        if (!created.ok) throw new Error("setup failed");
      }

      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) => rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: `N-${i}`, name: "車", note: "" })),
      );

      expect(results.filter((r) => r.ok)).toHaveLength(2);
      expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.error.code)).toEqual(Array(3).fill("site_full"));
      expect(await activeIn(siteId)).toBe(30);
      expect((await rules.queries.listAuditLog()).filter((e) => e.action === "lift.created")).toHaveLength(30);
    });

    it("廠區已有 29 台時同時新增一台、把兩台換進來：只有一個成功，不會超過 30 台", async () => {
      const south = await rules.commands.createSite(admin, { name: "南廠" });
      if (!south.ok) throw new Error("setup failed");
      for (let i = 1; i <= 29; i++) {
        const created = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: `A-${i}`, name: "車", note: "" });
        if (!created.ok) throw new Error("setup failed");
      }
      const movers = [];
      for (const code of ["S-1", "S-2"]) {
        const created = await rules.commands.createLift(admin, { siteId: south.value.id, serialNumber: testSerialNumber(), code, name: "車", note: "" });
        if (!created.ok) throw new Error("setup failed");
        movers.push(created.value);
      }

      const results = await Promise.all([
        rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: "N-1", name: "車", note: "" }),
        ...movers.map((m) => rules.commands.moveLift(admin, m.id, { siteId: siteId })),
      ]);

      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.error.code)).toEqual(Array(2).fill("site_full"));
      expect(await activeIn(siteId)).toBe(30);
    });
  });

  describe("停用廠區和把車放進廠區同時發生", () => {
    /** 停用的廠區裡不能有未除役的自走車 */
    async function expectNoLiftsInDisabledSites() {
      const sites = await rules.queries.listSites();
      const disabled = new Set(sites.filter((s) => s.status === "disabled").map((s) => s.id));
      const stranded = (await rules.queries.listLifts()).filter((l) => disabled.has(l.siteId) && l.status !== "retired");
      expect(stranded).toEqual([]);
    }

    it("同時停用廠區和新增自走車到那個廠區：只有一個成功，另一個說明原因，停用的廠區裡不會有車", async () => {
      for (let round = 0; round < 20; round++) {
        const site = await rules.commands.createSite(admin, { name: `廠區 ${round}` });
        if (!site.ok) throw new Error("setup failed");

        const [disabled, created] = await Promise.all([
          rules.commands.disableSite(admin, site.value.id),
          rules.commands.createLift(admin, { siteId: site.value.id, serialNumber: testSerialNumber(), code: "A-01", name: "車", note: "" }),
        ]);

        // 先停用就不能新增；先新增就不能停用
        expect([disabled.ok, created.ok].sort()).toEqual([false, true]);
        if (!disabled.ok) expect(disabled.error.code).toBe("site_has_lifts");
        if (!created.ok) expect(created.error.code).toBe("site_disabled");
      }
      await expectNoLiftsInDisabledSites();
    });

    it("同時停用廠區和把車換到那個廠區：只有一個成功，另一個說明原因，不會丟出資料庫錯誤", async () => {
      for (let round = 0; round < 20; round++) {
        const site = await rules.commands.createSite(admin, { name: `廠區 ${round}` });
        const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: `M-${round}`, name: "車", note: "" });
        if (!site.ok || !lift.ok) throw new Error("setup failed");

        const [disabled, moved] = await Promise.all([
          rules.commands.disableSite(admin, site.value.id),
          rules.commands.moveLift(admin, lift.value.id, { siteId: site.value.id }),
        ]);

        expect([disabled.ok, moved.ok].sort()).toEqual([false, true]);
        if (!disabled.ok) expect(disabled.error.code).toBe("site_has_lifts");
        if (!moved.ok) expect(moved.error.code).toBe("site_disabled");
      }
      await expectNoLiftsInDisabledSites();
    });
  });

  describe("停用使用者", () => {
    async function activeUser(name: string): Promise<User> {
      const registered = await rules.commands.registerUser(admin, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
      if (!registered.ok) throw new Error("setup failed");
      await rules.commands.activateUser(admin, registered.value.id);
      return registered.value;
    }
    async function lifts(n: number): Promise<number[]> {
      const ids = [];
      for (let i = 0; i < n; i++) {
        const lift = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: `A-0${i}`, name: "車", note: "" });
        if (!lift.ok) throw new Error("setup failed");
        ids.push(lift.value.id);
      }
      return ids;
    }
    const as = (u: User): CommandContext => ({ actor: { type: "user", userId: u.id }, now: admin.now });

    it("停用後，狀態、連帶取消和操作紀錄都寫入資料庫並可讀回；預約天數只算有效預約", async () => {
      const [a, b] = await lifts(2);
      const ming = await activeUser("王小明");
      const kept = await rules.commands.reserve(as(ming), { liftId: a, startDate: "2026-12-13", endDate: "2026-12-13" });
      const later = await rules.commands.reserve(as(ming), { liftId: b, startDate: "2026-12-14", endDate: "2026-12-14" });
      if (!kept.ok || !later.ok) throw new Error("setup failed");
      // 隔天才停用：12/13 的預約已經過去，不會被取消
      const nextDay: CommandContext = { ...admin, now: new Date("2026-12-14T01:00:00Z") };

      const result = await rules.commands.disableUser(nextDay, ming.id);

      expect(result.ok && result.value.cancelled.map((r) => r.reservation.id)).toEqual([later.value.id]);
      const store = createMariaDbStore(db.pool);
      expect((await store.users.findById(ming.id))?.status).toBe("disabled");
      expect((await store.reservations.findById(later.value.id))?.status).toBe("cancelled");
      expect((await store.reservations.findById(kept.value.id))?.status).toBe("active");
      expect((await rules.queries.listAuditLog()).slice(0, 2).map((e) => e.action).sort()).toEqual([
        "reservation.cancelled",
        "user.disabled",
      ]);
      expect(await rules.queries.reservationDayCounts(nextDay.now)).toEqual({ [ming.id]: { thisMonth: 1, total: 1 } });
    });

    it("同時預約和停用：之後不會留下他今天以後的有效預約", async () => {
      const liftIds = await lifts(6);
      for (let round = 0; round < 5; round++) {
        const ming = await activeUser(`王小明${round}`);

        const [change, ...reserves] = await Promise.all([
          rules.commands.disableUser(admin, ming.id),
          ...liftIds.map((liftId, i) => rules.commands.reserve(as(ming), { liftId, startDate: `2026-12-${14 + i}`, endDate: `2026-12-${14 + i}` })),
        ]);

        if (!change.ok) throw new Error(change.error.message);
        const succeeded = reserves.flatMap((r) => (r.ok ? [r.value.id] : []));
        // 先成立的預約都被連帶取消；晚到的預約被擋下，原因是帳號已停用
        expect(change.value.cancelled.map((c) => c.reservation.id).sort()).toEqual(succeeded.sort());
        for (const r of reserves) if (!r.ok) expect(r.error.code).toBe("user_not_active");
        expect(await createMariaDbStore(db.pool).reservations.listActiveForUser(ming.id, "2026-12-13")).toEqual([]);
      }
    });

    it("使用者同時取消自己的預約時，每筆預約只被取消一次，不會出錯", async () => {
      const liftIds = await lifts(4);
      const ming = await activeUser("王小明");
      const reservations: Reservation[] = [];
      for (const [i, liftId] of liftIds.entries()) {
        const r = await rules.commands.reserve(as(ming), { liftId, startDate: `2026-12-${14 + i}`, endDate: `2026-12-${14 + i}` });
        if (!r.ok) throw new Error("setup failed");
        reservations.push(r.value);
      }

      const [change, ...cancels] = await Promise.all([
        rules.commands.disableUser(admin, ming.id),
        ...reservations.map((r) => rules.commands.cancelReservation(as(ming), r.id)),
      ]);

      if (!change.ok) throw new Error(change.error.message);
      expect(change.value.cancelled.length + cancels.filter((c) => c.ok).length).toBe(4);
      for (const c of cancels) if (!c.ok) expect(c.error.code).toBe("reservation_not_active");
      const log = await rules.queries.listAuditLog();
      expect(log.filter((e) => e.action === "reservation.cancelled")).toHaveLength(4);
    });
  });

  describe("管理者補登、取消、改派（MariaDB）", () => {
    async function activeUser(name: string): Promise<User> {
      const registered = await rules.commands.registerUser(admin, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
      if (!registered.ok) throw new Error("setup failed");
      await rules.commands.activateUser(admin, registered.value.id);
      return registered.value;
    }
    async function lift(code: string): Promise<number> {
      const created = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code, name: "車", note: "" });
      if (!created.ok) throw new Error("setup failed");
      return created.value.id;
    }

    it("補登過去的日期、改派、取消都寫入資料庫，預約管理頁讀得回來（含已取消的預約和備註）", async () => {
      const ming = await activeUser("王小明");
      const [a01, a02] = [await lift("A-01"), await lift("A-02")];

      const created = await rules.commands.adminReserve(admin, { userId: ming.id, liftId: a01, startDate: "2026-11-30", endDate: "2026-11-30", note: "補登" });
      if (!created.ok) throw new Error(created.error.message);
      const moved = await rules.commands.reassignReservation(admin, created.value.id, a02);
      if (!moved.ok) throw new Error(moved.error.message);
      const cancelled = await rules.commands.adminCancelReservation(admin, created.value.id);
      if (!cancelled.ok) throw new Error(cancelled.error.message);

      const { rows } = await rules.queries.reservationList({ from: "2026-11-01", to: "2026-11-30", siteId });
      expect(rows).toEqual([
        expect.objectContaining({
          reservation: expect.objectContaining({ liftId: a02, status: "cancelled", note: "補登", createdBy: admin.actor }),
          cancelledByName: "系統管理員",
        }),
      ]);
      expect((await rules.queries.listAuditLog({ liftId: a01 })).map((e) => e.action)).toEqual([
        "reservation.reassigned",
        "reservation.created",
        "lift.created",
      ]);
    });

    it("同時把兩筆預約改派到同一台車的同一天：只有一筆成功，另一筆回報已被預約", async () => {
      const [ming, hua] = [await activeUser("王小明"), await activeUser("李小華")];
      const [a01, a02, a03] = [await lift("A-01"), await lift("A-02"), await lift("A-03")];
      const r1 = await rules.commands.adminReserve(admin, { userId: ming.id, liftId: a01, startDate: "2026-12-20", endDate: "2026-12-20" });
      const r2 = await rules.commands.adminReserve(admin, { userId: hua.id, liftId: a02, startDate: "2026-12-20", endDate: "2026-12-20" });
      if (!r1.ok || !r2.ok) throw new Error("setup failed");

      const results = await Promise.all([
        rules.commands.reassignReservation(admin, r1.value.id, a03),
        rules.commands.reassignReservation(admin, r2.value.id, a03),
      ]);

      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.error.code)).toEqual(["lift_taken"]);
      const sameDay = await createMariaDbStore(db.pool).reservations.listActiveDays({ from: "2026-12-20", to: "2026-12-20" });
      expect(sameDay.filter((r) => r.liftId === a03)).toHaveLength(1);
      expect(await rules.queries.listAuditLog({ action: "reservation.reassigned" })).toHaveLength(1);
    });

    describe("使用者取消和管理者改派、取消同一筆預約同時發生（跑多輪）", () => {
      const ROUNDS = 12;
      /** 第 i 輪的預約日期：2026-12-15 起往後，都還在使用者的取消期限內 */
      const dayOf = (i: number) => `2026-12-${String(15 + i).padStart(2, "0")}`;

      it("使用者帶著原本的車確認取消、管理者同時改派：只有一個成功；改派後的預約不會被使用者取消", async () => {
        const ming = await activeUser("王小明");
        const [a01, a02] = [await lift("A-01"), await lift("A-02")];
        const asMing: CommandContext = { actor: { type: "user", userId: ming.id }, now: admin.now };
        let reassignedWins = 0;

        for (let i = 0; i < ROUNDS; i++) {
          const created = await rules.commands.adminReserve(admin, { userId: ming.id, liftId: a01, startDate: dayOf(i), endDate: dayOf(i) });
          if (!created.ok) throw new Error(created.error.message);
          const id = created.value.id;

          const [moved, cancelled] = await Promise.all([
            rules.commands.reassignReservation(admin, id, a02),
            rules.commands.cancelReservation(asMing, id, a01),
          ]);

          const after = (await createMariaDbStore(db.pool).reservations.findById(id))!;
          if (moved.ok) {
            reassignedWins++;
            expect(cancelled).toEqual({ ok: false, error: expect.objectContaining({ code: "reservation_reassigned" }) });
            expect(after).toMatchObject({ status: "active", liftId: a02 });
          } else {
            expect(moved).toEqual({ ok: false, error: expect.objectContaining({ code: "reservation_not_active" }) });
            expect(cancelled.ok).toBe(true);
            expect(after).toMatchObject({ status: "cancelled", liftId: a01 });
          }
        }

        const log = await rules.queries.listAuditLog();
        expect(log.filter((e) => e.action === "reservation.reassigned")).toHaveLength(reassignedWins);
        expect(log.filter((e) => e.action === "reservation.cancelled")).toHaveLength(ROUNDS - reassignedWins);
      });

      it("同一筆預約同時改派到兩台不同的車：不會丟出資料庫錯誤；後改派的操作紀錄和推播，原本的車是先改派後的車", async () => {
        const ming = await activeUser("王小明");
        const [a01, a02, a03] = [await lift("A-01"), await lift("A-02"), await lift("A-03")];

        for (let i = 0; i < ROUNDS; i++) {
          const created = await rules.commands.adminReserve(admin, { userId: ming.id, liftId: a01, startDate: dayOf(i), endDate: dayOf(i) });
          if (!created.ok) throw new Error(created.error.message);
          const id = created.value.id;

          const results = await Promise.all([
            rules.commands.reassignReservation(admin, id, a02),
            rules.commands.reassignReservation(admin, id, a03),
          ]);

          expect(results.every((r) => r.ok)).toBe(true);
          const final = (await createMariaDbStore(db.pool).reservations.findById(id))!;
          // 依時間由新到舊：最後一次改派的 before 是第一次改派的 after，最後的車是最後一次改派的 after
          const [last, first] = (await rules.queries.listAuditLog({ action: "reservation.reassigned" })).filter((e) => e.target.id === id);
          expect(first.summary).toMatchObject({ before: { liftId: a01 } });
          expect(last.summary).toMatchObject({
            before: { liftId: (first.summary.after as { liftId: number }).liftId },
            after: { liftId: final.liftId },
          });
          const lastResult = results.find((r) => r.ok && r.value.reassigned.liftId === final.liftId)!;
          expect(lastResult.ok && lastResult.notifications[0]).toMatchObject({
            from: { id: (first.summary.after as { liftId: number }).liftId },
          });
        }
      });

      it("管理者同時取消和改派同一筆預約：不會丟出資料庫錯誤，預約最後是已取消；取消的操作紀錄記下取消當時的車", async () => {
        const ming = await activeUser("王小明");
        const [a01, a02] = [await lift("A-01"), await lift("A-02")];

        for (let i = 0; i < ROUNDS; i++) {
          const created = await rules.commands.adminReserve(admin, { userId: ming.id, liftId: a01, startDate: dayOf(i), endDate: dayOf(i) });
          if (!created.ok) throw new Error(created.error.message);
          const id = created.value.id;

          const [moved, cancelled] = await Promise.all([
            rules.commands.reassignReservation(admin, id, a02),
            rules.commands.adminCancelReservation(admin, id),
          ]);

          // 先取消時改派回報已取消；先改派時取消的是改派後的預約
          expect(cancelled.ok).toBe(true);
          if (!moved.ok) expect(moved.error.code).toBe("reservation_not_active");
          const final = (await createMariaDbStore(db.pool).reservations.findById(id))!;
          expect(final).toMatchObject({ status: "cancelled", liftId: moved.ok ? a02 : a01 });
          const [entry] = await rules.queries.listAuditLog({ action: "reservation.cancelled" });
          expect(entry).toMatchObject({ target: { id }, summary: expect.objectContaining({ liftId: final.liftId }) });
        }
      });
    });
  });

  describe("操作紀錄：自走車時間軸、下載 CSV（MariaDB）", () => {
    const at = (s: string): CommandContext => ({ ...admin, now: new Date(`${s}+08:00`) });

    async function lift(code: string, ctx: CommandContext = admin): Promise<number> {
      const created = await rules.commands.createLift(ctx, { siteId, serialNumber: testSerialNumber(), code, name: `${code} 號車`, note: "" });
      if (!created.ok) throw new Error("setup failed");
      return created.value.id;
    }

    it("時間軸只列這台車近 3 個月的紀錄（含改派出去的預約）；看更早往前載入，直到沒有更早的紀錄", async () => {
      const registered = await rules.commands.registerUser(admin, { lineUserId: "U-ming", name: "王小明", phone: "0912345678", trade: "partition" });
      if (!registered.ok) throw new Error("setup failed");
      await rules.commands.activateUser(admin, registered.value.id);
      const a01 = await lift("A-01", at("2026-01-05T08:00:00"));
      const a02 = await lift("A-02", at("2026-01-05T08:00:01"));
      await rules.commands.setLiftStatus(at("2026-09-14T23:59:59"), a01, "maintenance");
      await rules.commands.setLiftStatus(at("2026-09-15T00:00:00"), a01, "available");
      const reserved = await rules.commands.adminReserve(at("2026-12-10T08:00:00"), { userId: registered.value.id, liftId: a01, startDate: "2026-12-20", endDate: "2026-12-20" });
      if (!reserved.ok) throw new Error(reserved.error.message);
      const moved = await rules.commands.reassignReservation(at("2026-12-10T09:00:00"), reserved.value.id, a02);
      if (!moved.ok) throw new Error(moved.error.message);

      const now = new Date("2026-12-15T14:00:00+08:00");
      const first = await rules.queries.liftTimeline(a01, { now });
      expect(first.rows.map((r) => r.entry.action)).toEqual(["reservation.reassigned", "reservation.created", "lift.maintenance_ended"]);
      expect(first.earlier).toBe("2026-06-15");

      const second = await rules.queries.liftTimeline(a01, { now, since: first.earlier! });
      expect(second.rows).toHaveLength(4);
      expect(second.earlier).toBe("2026-01-05");

      const last = await rules.queries.liftTimeline(a01, { now, since: second.earlier! });
      expect(last.rows.map((r) => r.entry.action)).toEqual([
        "reservation.reassigned",
        "reservation.created",
        "lift.maintenance_ended",
        "lift.maintenance_started",
        "lift.created",
      ]);
      expect(last.earlier).toBeNull();
    });

    it("下載 CSV 包含超過一頁的全部符合紀錄；匯出紀錄寫入資料庫並可讀回、可篩選，篩選條件裡的自走車和廠區不會讓它出現在那台車的紀錄裡", async () => {
      const a01 = await lift("A-01", at("2026-12-01T08:00:00"));
      const store = createMariaDbStore(db.pool);
      const base = { actor: { type: "admin", adminId: 1 } as const, actorRole: "system_admin" as const, channel: "platform" as const };
      for (let i = 0; i < AUDIT_LOG_PAGE_SIZE + 2; i++) {
        await store.auditLog.append({ ...base, occurredAt: new Date(Date.UTC(2026, 11, 2, 0, 0, i)), action: "lift.maintenance_ended", target: { type: "lift", id: a01 }, summary: { siteId } });
      }

      const exported = await rules.commands.exportAuditLog(at("2026-12-15T14:03:22"), { from: "2026-12-02", liftId: a01, siteId });
      if (!exported.ok) throw new Error(exported.error.message);
      expect(exported.value).toHaveLength(AUDIT_LOG_PAGE_SIZE + 2);
      const csv = auditLogCsv(exported.value);
      expect(csv.startsWith("\uFEFF紀錄編號,時間,")).toBe(true);
      expect(csv.split("\r\n")[1]).toMatch(/^\d+,2026-12-02 08:08:21,系統管理員,系統管理員,平台,解除維修中,北廠,[^,]+,A-01,A-01 號車,,,$/);

      const [entry] = await rules.queries.listAuditLog({ action: "audit_log.exported" });
      expect(entry).toMatchObject({
        actor: admin.actor,
        actorRole: "system_admin",
        channel: "platform",
        target: { type: "audit_log", id: 0 },
        summary: { filter: { from: "2026-12-02", liftId: a01, siteId }, count: AUDIT_LOG_PAGE_SIZE + 2 },
      });
      expect((await rules.queries.auditLogPage({ action: "audit_log.exported", actorRole: "system_admin", channel: "platform" })).rows).toEqual([
        expect.objectContaining({ actionLabel: "匯出操作紀錄", detail: expect.stringMatching(new RegExp(`^篩選：日期 2026-12-02～、自走車 北廠 TEST-SN-\\d+、廠區 北廠；共 ${AUDIT_LOG_PAGE_SIZE + 2} 筆$`)) }),
      ]);
      expect(await rules.queries.listAuditLog({ action: "audit_log.exported", liftId: a01 })).toEqual([]);
      expect(await rules.queries.listAuditLog({ action: "audit_log.exported", siteId })).toEqual([]);
    });
  });
  describe("一段日期（MariaDB）", () => {
    async function people(names: string[]): Promise<User[]> {
      const users = [];
      for (const name of names) {
        const registered = await rules.commands.registerUser(admin, { lineUserId: `U-${name}`, name, phone: "0912345678", trade: "partition" });
        if (!registered.ok) throw new Error("setup failed");
        await rules.commands.activateUser(admin, registered.value.id);
        users.push(registered.value);
      }
      return users;
    }
    async function liftIds(n: number): Promise<number[]> {
      const ids = [];
      for (let i = 1; i <= n; i++) {
        const created = await rules.commands.createLift(admin, { siteId, serialNumber: testSerialNumber(), code: `R-${i}`, name: `${i} 號車`, note: "" });
        if (!created.ok) throw new Error("setup failed");
        ids.push(created.value.id);
      }
      return ids;
    }
    const as = (u: User, now = admin.now): CommandContext => ({ actor: { type: "user", userId: u.id }, now });

    it("同一台車在重疊的兩段日期：兩個人同時送出，只有一段成立，另一段整段沒有寫入並回傳卡住的日期", async () => {
      const [liftId] = await liftIds(1);
      const [ming, hua] = await people(["王小明", "李小華"]);

      const results = await Promise.all([
        rules.commands.reserve(as(ming), { liftId, startDate: "2026-12-14", endDate: "2026-12-18" }),
        rules.commands.reserve(as(hua), { liftId, startDate: "2026-12-17", endDate: "2026-12-20" }),
      ]);

      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const failed = results.find((r) => !r.ok);
      expect(failed).toEqual({ ok: false, error: expect.objectContaining({ code: "lift_taken", blockedDates: ["2026-12-17", "2026-12-18"] }) });
      const store = createMariaDbStore(db.pool);
      expect(await store.reservations.list()).toHaveLength(1);
      expect(await store.reservations.listActiveDays({ from: "2026-12-14", to: "2026-12-20" })).toHaveLength(results[0].ok ? 5 : 4);
      expect((await rules.queries.listAuditLog()).filter((e) => e.action === "reservation.created")).toHaveLength(1);
    });

    it("跑多輪：好幾個人同時預約同一台車互相重疊的日期，每一天最多只有一個人，失敗的整段都沒有寫入", async () => {
      const [liftId] = await liftIds(1);
      const users = await people(["甲", "乙", "丙", "丁"]);
      const store = createMariaDbStore(db.pool);
      for (let round = 0; round < 5; round++) {
        const results = await Promise.all(
          users.map((u, i) => rules.commands.reserve(as(u), { liftId, startDate: `2026-12-${14 + i}`, endDate: `2026-12-${17 + i}` })),
        );
        const days = await store.reservations.listActiveDays({ from: "2026-12-14", to: "2026-12-31" });
        expect(new Set(days.map((d) => d.date)).size).toBe(days.length);
        const ok = results.filter((r) => r.ok);
        expect(days).toHaveLength(ok.length * 4);
        for (const r of results) if (!r.ok) expect(r.error.blockedDates?.length).toBeGreaterThan(0);
        for (const r of ok) if (r.ok) await rules.commands.adminCancelReservation(admin, r.value.id);
      }
    });

    it("同一個人在重疊的日期預約兩台車：同時送出時兩段都成立", async () => {
      const [a, b] = await liftIds(2);
      const [ming] = await people(["王小明"]);

      const results = await Promise.all([
        rules.commands.reserve(as(ming), { liftId: a, startDate: "2026-12-14", endDate: "2026-12-16" }),
        rules.commands.reserve(as(ming), { liftId: b, startDate: "2026-12-16", endDate: "2026-12-19" }),
      ]);

      expect(results.filter((r) => r.ok)).toHaveLength(2);
    });

    it("後送出的預約範圍裡有一天卡住：整段都沒有寫入，回傳卡住的日期", async () => {
      const [a, b] = await liftIds(2);
      const [ming, hua] = await people(["王小明", "李小華"]);
      await rules.commands.reserve(as(hua), { liftId: a, startDate: "2026-12-16", endDate: "2026-12-16" });
      await rules.commands.reserve(as(ming), { liftId: b, startDate: "2026-12-19", endDate: "2026-12-19" });

      const result = await rules.commands.reserve(as(ming), { liftId: a, startDate: "2026-12-14", endDate: "2026-12-20" });

      // 自己 12/19 預約的是別台車，不算卡住
      expect(!result.ok && result.error.blockedDates).toEqual(["2026-12-16"]);
      expect((await createMariaDbStore(db.pool).reservations.list({ liftId: a })).map((r) => r.userId)).toEqual([hua.id]);
    });

    it("提早結束：今天仍有效，明天起的日子可以被別人預約", async () => {
      const [liftId] = await liftIds(1);
      const [ming, hua] = await people(["王小明", "李小華"]);
      const r = await rules.commands.reserve(as(ming), { liftId, startDate: "2026-12-13", endDate: "2026-12-17" });
      if (!r.ok) throw new Error(r.error.message);
      const day2 = new Date("2026-12-14T09:00:00+08:00");

      const ended = await rules.commands.endReservationEarly(as(ming, day2), r.value.id);

      expect(ended.ok && ended.value.activeRange).toEqual({ from: "2026-12-13", to: "2026-12-14" });
      expect((await rules.queries.dayStatus("2026-12-14"))[0].reservation?.userId).toBe(ming.id);
      const next = await rules.commands.reserve(as(hua, day2), { liftId, startDate: "2026-12-15", endDate: "2026-12-17" });
      expect(next.ok).toBe(true);
      expect(await rules.queries.listAuditLog({ action: "reservation.ended_early" })).toHaveLength(1);
    });

    it("管理者改派中間幾天到別的廠區：拆成三段寫入資料庫，被改派的日子記成新廠區", async () => {
      const south = await createMariaDbStore(db.pool).sites.insert({ name: "南廠", status: "active" });
      const [a] = await liftIds(1);
      const b = await rules.commands.createLift(admin, { siteId: south.id, serialNumber: testSerialNumber(), code: "S-5", name: "五號車", note: "" });
      if (!b.ok) throw new Error("setup failed");
      const [ming] = await people(["王小明"]);
      const r = await rules.commands.reserve(as(ming), { liftId: a, startDate: "2026-12-20", endDate: "2026-12-25" });
      if (!r.ok) throw new Error(r.error.message);

      const result = await rules.commands.reassignReservation(admin, r.value.id, b.value.id, { from: "2026-12-22", to: "2026-12-23" });

      expect(result.ok).toBe(true);
      const store = createMariaDbStore(db.pool);
      // list() 依建立時間排，這裡依開始日重排來看拆成的三段
      const list = (await store.reservations.list({ userId: ming.id })).sort((x, y) => x.startDate.localeCompare(y.startDate));
      expect(list.map((x) => [x.startDate, x.endDate, x.liftId, x.siteId, x.splitFromId])).toEqual([
        ["2026-12-20", "2026-12-21", a, siteId, null],
        ["2026-12-22", "2026-12-23", b.value.id, south.id, r.value.id],
        ["2026-12-24", "2026-12-25", a, siteId, r.value.id],
      ]);
      expect((await store.reservations.days(list[1].id)).map((d) => [d.date, d.siteId])).toEqual([
        ["2026-12-22", south.id],
        ["2026-12-23", south.id],
      ]);
    });

    it("使用者提早結束和管理者改派其中幾天同時發生：不會出錯，日子不會重複", async () => {
      const [a, b] = await liftIds(2);
      const [ming] = await people(["王小明"]);
      const day2 = new Date("2026-12-14T09:00:00+08:00");
      for (let round = 0; round < 5; round++) {
        const r = await rules.commands.adminReserve(admin, { userId: ming.id, liftId: a, startDate: "2026-12-13", endDate: "2026-12-18" });
        if (!r.ok) throw new Error(r.error.message);

        const results = await Promise.allSettled([
          rules.commands.endReservationEarly(as(ming, day2), r.value.id),
          rules.commands.reassignReservation({ ...admin, now: day2 }, r.value.id, b, { from: "2026-12-16", to: "2026-12-17" }),
        ]);

        expect(results.every((x) => x.status === "fulfilled")).toBe(true);
        const days = await createMariaDbStore(db.pool).reservations.listActiveDays({ from: "2026-12-13", to: "2026-12-18" });
        expect(new Set(days.map((d) => d.date)).size).toBe(days.length);
        for (const x of await createMariaDbStore(db.pool).reservations.list({ userId: ming.id })) {
          if (x.status === "active") await rules.commands.adminCancelReservation(admin, x.id);
        }
      }
    });
  });
});
