import type { RowDataPacket } from "mysql2/promise";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createMariaDbStore } from "@/reservation/mariadb-store";
import { migrate, migrations } from "./migrations";
import { openTestDatabase } from "./test-database";

const db = openTestDatabase();

afterAll(() => db.close());

/** 清掉所有資料表，再只套用 until（含）以前的 migration，模擬還沒升級的資料庫 */
async function migrateUntil(until: string) {
  const conn = await db.pool.getConnection();
  try {
    await conn.query("SET FOREIGN_KEY_CHECKS = 0");
    const [tables] = await conn.query<(RowDataPacket & { name: string })[]>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()",
    );
    for (const { name } of tables) await conn.query(`DROP TABLE \`${name}\``);
    await conn.query("SET FOREIGN_KEY_CHECKS = 1");
    await conn.query(`CREATE TABLE schema_migrations (
      id VARCHAR(128) PRIMARY KEY,
      applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB`);
    for (const m of migrations) {
      for (const sql of m.statements) await conn.query(sql);
      await conn.query("INSERT INTO schema_migrations (id) VALUES (?)", [m.id]);
      if (m.id === until) break;
    }
  } finally {
    conn.release();
  }
}

/** 0004 時的資料：兩台自走車、一位使用者、一筆預約 */
async function seedBeforeSites() {
  await db.pool.query(`INSERT INTO lifts (id, code, name, note) VALUES (1, 'A-01', '一號車', ''), (2, 'B-01', '二號車', '')`);
  await db.pool.query(
    `INSERT INTO users (id, line_user_id, name, status, note, created_at) VALUES (1, 'U1', '王小明', 'active', '', NOW(3))`,
  );
  await db.pool.query(
    `INSERT INTO reservations (date, lift_id, user_id, created_at, created_by_type, created_by_id)
     VALUES ('2026-12-14', 1, 1, NOW(3), 'user', 1)`,
  );
}

describe("migration 0008_sites", () => {
  beforeEach(async () => {
    await migrateUntil("0004_reservation_cancellation");
  });

  // 最後把資料庫恢復成完整、空白的結構，給其他整合測試使用
  afterAll(async () => {
    await migrate(db.pool);
    await db.reset();
  });

  it("已經有自走車時，建立「預設廠區」並把既有的自走車和預約都放進去", async () => {
    await seedBeforeSites();

    await migrate(db.pool);

    const store = createMariaDbStore(db.pool);
    const sites = await store.sites.list();
    expect(sites).toEqual([{ id: expect.any(Number), name: "預設廠區", status: "active" }]);
    expect((await store.lifts.list()).map((l) => [l.code, l.siteId])).toEqual([
      ["A-01", sites[0].id],
      ["B-01", sites[0].id],
    ]);
    const [reservation] = await store.reservations.list();
    expect(reservation.siteId).toBe(sites[0].id);
  });

  it("空的資料庫不會多出預設廠區", async () => {
    await migrate(db.pool);

    expect(await createMariaDbStore(db.pool).sites.list()).toEqual([]);
  });

  it("套用後，編號改成在同一廠區內唯一", async () => {
    await seedBeforeSites();
    await migrate(db.pool);
    const store = createMariaDbStore(db.pool);
    const south = await store.sites.insert({ name: "南廠", status: "active" });
    const [defaultSite] = (await store.sites.list()).filter((s) => s.name === "預設廠區");

    await store.lifts.insert({ siteId: south.id, serialNumber: "SN-S1", code: "A-01", name: "南廠一號", note: "", status: "available" });
    await expect(
      store.lifts.insert({ siteId: defaultSite.id, serialNumber: "SN-D1", code: "A-01", name: "重複", note: "", status: "available" }),
    ).rejects.toMatchObject({ field: "code" });
  });

  it("中途失敗後重新套用，可以從頭再跑一次", async () => {
    await seedBeforeSites();
    const pending = migrations.find((m) => m.id === "0008_sites")!;
    // 模擬只跑了一半就中斷：schema_migrations 還沒記下 0008
    for (const sql of pending.statements.slice(0, 5)) await db.pool.query(sql);

    await migrate(db.pool);

    const store = createMariaDbStore(db.pool);
    const sites = await store.sites.list();
    expect(sites.map((s) => s.name)).toEqual(["預設廠區"]);
    expect((await store.lifts.list()).map((l) => l.siteId)).toEqual([sites[0].id, sites[0].id]);
    const [reservation] = await store.reservations.list();
    expect(reservation.siteId).toBe(sites[0].id);
  });
});

describe("migration 0009_repair_reports", () => {
  beforeEach(async () => {
    await migrateUntil("0008_sites");
  });

  afterAll(async () => {
    await migrate(db.pool);
    await db.reset();
  });

  it("在已有資料的資料庫上新增報修資料表，既有資料不變；報修要對得上自走車、廠區和報修人", async () => {
    await db.pool.query(`INSERT INTO sites (id, name) VALUES (1, '北廠')`);
    await db.pool.query(`INSERT INTO lifts (id, site_id, code, name, note) VALUES (1, 1, 'A-01', '一號車', '')`);
    await db.pool.query(
      `INSERT INTO users (id, line_user_id, name, status, note, created_at) VALUES (1, 'U1', '王小明', 'active', '', NOW(3))`,
    );

    await migrate(db.pool);

    const store = createMariaDbStore(db.pool);
    expect((await store.lifts.list()).map((l) => [l.code, l.status])).toEqual([["A-01", "available"]]);
    const at = new Date("2026-12-13T01:00:00.000Z");
    const report = await store.repairReports.insert({ liftId: 1, siteId: 1, reporterId: 1, description: "異音", createdAt: at });
    expect(await store.repairReports.list()).toEqual([report]);
    await expect(
      store.repairReports.insert({ liftId: 999, siteId: 1, reporterId: 1, description: "不存在的車", createdAt: at }),
    ).rejects.toMatchObject({ code: "ER_NO_REFERENCED_ROW_2" });
  });
});

describe("migration 0010_reservation_note", () => {
  beforeEach(async () => {
    await migrateUntil("0009_repair_reports");
  });

  afterAll(async () => {
    await migrate(db.pool);
    await db.reset();
  });

  it("既有的預約升級後沒有備註（空字串）；之後新增的預約可以存備註", async () => {
    await db.pool.query(`INSERT INTO sites (id, name) VALUES (1, '北廠')`);
    await db.pool.query(`INSERT INTO lifts (id, site_id, code, name, note) VALUES (1, 1, 'A-01', '一號車', '')`);
    await db.pool.query(
      `INSERT INTO users (id, line_user_id, name, status, note, created_at) VALUES (1, 'U1', '王小明', 'active', '', NOW(3))`,
    );
    await db.pool.query(
      `INSERT INTO reservations (date, lift_id, site_id, user_id, status, created_at, created_by_type, created_by_id)
       VALUES ('2026-12-14', 1, 1, 1, 'active', NOW(3), 'user', 1)`,
    );

    await migrate(db.pool);

    const store = createMariaDbStore(db.pool);
    const [existing] = await store.reservations.list();
    expect(existing).toMatchObject({ startDate: "2026-12-14", endDate: "2026-12-14", liftId: 1, userId: 1, note: "" });
    const created = await store.reservations.insert({
      startDate: "2026-12-15",
      endDate: "2026-12-15",
      liftId: 1,
      siteId: 1,
      liftCode: "A-01",
      liftSerialNumber: "TEMP-1",
      userId: 1,
      createdAt: new Date("2026-12-13T01:00:00.000Z"),
      createdBy: { type: "user", userId: 1 },
      note: "早上 7 點到場",
    });
    expect((await store.reservations.findById(created.id))?.note).toBe("早上 7 點到場");
  });
});

describe("migration 0011_trade_public_works", () => {
  beforeEach(async () => {
    await migrateUntil("0010_reservation_note");
  });

  afterAll(async () => {
    await migrate(db.pool);
    await db.reset();
  });

  async function tradeColumn() {
    const [rows] = await db.pool.query<(RowDataPacket & { type: string; nullable: string })[]>(
      `SELECT column_type AS type, is_nullable AS nullable FROM information_schema.columns
       WHERE table_schema = DATABASE() AND table_name = 'users' AND column_name = 'trade'`,
    );
    return rows[0];
  }

  it("工種 ENUM 只在最後加上 public_works，既有的值、順序和可以不填都不變；既有使用者的工種不變", async () => {
    await db.pool.query(
      `INSERT INTO users (id, line_user_id, name, phone, trade, status, note, created_at) VALUES
       (1, 'U1', '甲', '0912345678', 'partition', 'active', '', NOW(3)),
       (2, 'U2', '乙', '0912345678', 'square_tube', 'active', '', NOW(3)),
       (3, 'U3', '丙', '0912345678', 'grouting', 'pending', '', NOW(3)),
       (4, 'U4', '丁', '0912345678', 'putty', 'disabled', '', NOW(3)),
       (5, 'U5', '戊', NULL, NULL, 'active', '', NOW(3))`,
    );
    expect(await tradeColumn()).toEqual(
      expect.objectContaining({ type: "enum('partition','square_tube','grouting','putty')", nullable: "YES" }),
    );

    await migrate(db.pool);

    expect(await tradeColumn()).toEqual(
      expect.objectContaining({ type: "enum('partition','square_tube','grouting','putty','public_works')", nullable: "YES" }),
    );
    const store = createMariaDbStore(db.pool);
    expect((await store.users.list()).map((u) => [u.id, u.trade])).toEqual([
      [1, "partition"],
      [2, "square_tube"],
      [3, "grouting"],
      [4, "putty"],
      [5, null],
    ]);
  });

  it("升級後，工種是工務的使用者可以寫入、讀回，也可以從別的工種改成工務", async () => {
    await migrate(db.pool);
    const store = createMariaDbStore(db.pool);
    const createdAt = new Date("2026-12-17T01:00:00.000Z");

    const created = await store.users.insert({
      lineUserId: "U1",
      name: "王小明",
      phone: "0912345678",
      trade: "public_works",
      status: "pending",
      role: "user",
      note: "",
      createdAt,
    });
    expect((await store.users.findById(created.id))?.trade).toBe("public_works");

    const other = await store.users.insert({
      lineUserId: "U2",
      name: "李小華",
      phone: "0912345678",
      trade: "putty",
      status: "active",
      role: "user",
      note: "",
      createdAt,
    });
    await store.users.update(other.id, { trade: "public_works" });
    expect((await store.users.findByLineUserId("U2"))?.trade).toBe("public_works");
  });
});

describe("migration 0012_reservation_days", () => {
  beforeEach(async () => {
    await migrateUntil("0011_trade_public_works");
  });

  afterAll(async () => {
    await migrate(db.pool);
    await db.reset();
  });

  /** 0010 時的資料：兩台車、兩位使用者、四筆單日預約（有效、本人取消、管理者取消、維修中連帶取消） */
  async function seedSingleDayReservations() {
    await db.pool.query(`INSERT INTO sites (id, name) VALUES (1, '北廠'), (2, '南廠')`);
    await db.pool.query(`INSERT INTO lifts (id, site_id, code, name, note) VALUES (1, 1, 'A-01', '一號車', ''), (2, 2, 'B-01', '二號車', '')`);
    await db.pool.query(
      `INSERT INTO users (id, line_user_id, name, status, note, created_at)
       VALUES (1, 'U1', '王小明', 'active', '', NOW(3)), (2, 'U2', '李小華', 'active', '', NOW(3))`,
    );
    await db.pool.query(
      `INSERT INTO reservations
        (id, date, lift_id, site_id, user_id, status, created_at, created_by_type, created_by_id, note, cancelled_at, cancelled_by_type, cancelled_by_id)
       VALUES
        (11, '2026-12-14', 1, 1, 1, 'active', '2026-12-10 01:00:00.000', 'user', 1, '早上到場', NULL, NULL, NULL),
        (12, '2026-12-15', 1, 1, 1, 'cancelled', '2026-12-10 01:00:00.000', 'user', 1, '', '2026-12-11 02:00:00.000', 'user', 1),
        (13, '2026-12-15', 2, 2, 2, 'cancelled', '2026-12-10 01:00:00.000', 'admin', 1, '', '2026-12-11 03:00:00.000', 'admin', 1),
        (14, '2026-12-16', 2, 2, 2, 'cancelled', '2026-12-10 01:00:00.000', 'user', 2, '補登', '2026-12-11 04:00:00.000', 'user', 5)`,
    );
    await db.pool.query(
      `INSERT INTO audit_log (occurred_at, actor_type, actor_id, actor_role, channel, action, target_type, target_id, summary)
       VALUES ('2026-12-11 04:00:00.000', 'user', 5, 'manager', 'platform', 'reservation.cancelled', 'reservation', 14,
         '{"date":"2026-12-16","reason":"lift.maintenance_started"}')`,
    );
  }

  it("既有預約搬成開始日＝結束日的預約：編號、狀態、取消資訊、備註、廠區不變", async () => {
    await seedSingleDayReservations();

    await migrate(db.pool);

    const store = createMariaDbStore(db.pool);
    // list() 依建立時間排，這裡依編號重排來對照搬移前的資料
    const list = (await store.reservations.list()).sort((a, b) => a.id - b.id);
    expect(list.map((r) => [r.id, r.startDate, r.endDate, r.liftId, r.siteId, r.userId, r.status, r.note])).toEqual([
      [11, "2026-12-14", "2026-12-14", 1, 1, 1, "active", "早上到場"],
      [12, "2026-12-15", "2026-12-15", 1, 1, 1, "cancelled", ""],
      [13, "2026-12-15", "2026-12-15", 2, 2, 2, "cancelled", ""],
      [14, "2026-12-16", "2026-12-16", 2, 2, 2, "cancelled", "補登"],
    ]);
    expect(list[0]).toMatchObject({ activeDays: 1, activeRange: { from: "2026-12-14", to: "2026-12-14" }, cancelledAt: null });
    expect(list[1]).toMatchObject({ cancelledAt: new Date("2026-12-11T02:00:00.000Z"), cancelledBy: { type: "user", userId: 1 } });
    expect(list[2]).toMatchObject({ cancelledAt: new Date("2026-12-11T03:00:00.000Z"), cancelledBy: { type: "admin", adminId: 1 } });
    expect(list[3]).toMatchObject({ cancelledBy: { type: "user", userId: 5 } });
    const reasons = await Promise.all(list.map(async (r) => (await store.reservations.days(r.id)).map((d) => [d.date, d.siteId, d.cancelReason])));
    expect(reasons).toEqual([
      [["2026-12-14", 1, null]],
      [["2026-12-15", 1, "user_cancelled"]],
      [["2026-12-15", 2, "manager_cancelled"]],
      [["2026-12-16", 2, "maintenance"]],
    ]);
  });

  it("搬移後「一天一車一人」由每天的列把關：已取消的日子不擋，有效的日子擋", async () => {
    await seedSingleDayReservations();
    await migrate(db.pool);
    const store = createMariaDbStore(db.pool);
    const base = {
      siteId: 1,
      liftCode: "A-01",
      liftSerialNumber: "TEMP-1",
      createdAt: new Date("2026-12-13T01:00:00.000Z"),
      createdBy: { type: "user" as const, userId: 2 },
    };

    await expect(store.reservations.insert({ ...base, startDate: "2026-12-13", endDate: "2026-12-14", liftId: 1, userId: 2 })).rejects.toMatchObject({
      field: "liftDate",
    });
    const created = await store.reservations.insert({ ...base, startDate: "2026-12-15", endDate: "2026-12-16", liftId: 1, userId: 2 });
    expect(created.id).toBeGreaterThan(14);
  });

  it("中途失敗後重新套用，可以從頭再跑一次，不會重複搬移", async () => {
    await seedSingleDayReservations();
    const pending = migrations.find((m) => m.id === "0012_reservation_days")!;
    // 模擬跑到拿掉原本的欄位之後才中斷：schema_migrations 還沒記下 0012（同一個連線，連線變數才接得上）
    const dropColumns = pending.statements.findIndex((sql) => sql.includes("DROP COLUMN IF EXISTS date"));
    const conn = await db.pool.getConnection();
    try {
      for (const sql of pending.statements.slice(0, dropColumns + 1)) await conn.query(sql);
    } finally {
      conn.release();
    }

    await migrate(db.pool);

    const store = createMariaDbStore(db.pool);
    expect((await store.reservations.list()).sort((a, b) => a.id - b.id).map((r) => [r.id, r.startDate, r.status])).toEqual([
      [11, "2026-12-14", "active"],
      [12, "2026-12-15", "cancelled"],
      [13, "2026-12-15", "cancelled"],
      [14, "2026-12-16", "cancelled"],
    ]);
    expect(await store.reservations.listActiveDays({ from: "2026-12-01", to: "2026-12-31" })).toHaveLength(1);
  });
});

describe("migration 0013_lift_serial_number", () => {
  beforeEach(async () => {
    await migrateUntil("0012_reservation_days");
  });

  afterAll(async () => {
    await migrate(db.pool);
    await db.reset();
  });

  /** 0012 時的資料：兩個廠區、三台車（一台已除役）、一位使用者、兩筆預約 */
  async function seedBeforeSerialNumbers() {
    await db.pool.query(`INSERT INTO sites (id, name) VALUES (1, '北廠'), (2, '南廠')`);
    await db.pool.query(
      `INSERT INTO lifts (id, site_id, code, name, note, status) VALUES
       (1, 1, 'A-01', '一號車', '', 'available'), (2, 2, 'A-01', '南廠一號', '', 'available'), (3, 1, 'B-01', '舊車', '', 'retired')`,
    );
    await db.pool.query(
      `INSERT INTO users (id, line_user_id, name, status, note, created_at) VALUES (1, 'U1', '王小明', 'active', '', NOW(3))`,
    );
    await db.pool.query(
      `INSERT INTO reservations (id, start_date, end_date, lift_id, site_id, user_id, created_at, created_by_type, created_by_id, note)
       VALUES (11, '2026-12-14', '2026-12-15', 1, 1, 1, NOW(3), 'user', 1, ''), (12, '2026-12-01', '2026-12-01', 3, 1, 1, NOW(3), 'user', 1, '')`,
    );
    await db.pool.query(
      `INSERT INTO reservation_days (reservation_id, date, lift_id, site_id, user_id, status) VALUES
       (11, '2026-12-14', 1, 1, 1, 'active'), (11, '2026-12-15', 1, 1, 1, 'active'), (12, '2026-12-01', 3, 1, 1, 'active')`,
    );
  }

  it("現有的車原本的編號變成車號，出廠序號是 TEMP-<id>；既有預約記下當時的車號和出廠序號", async () => {
    await seedBeforeSerialNumbers();

    await migrate(db.pool);

    const store = createMariaDbStore(db.pool);
    expect((await store.lifts.list()).map((l) => [l.id, l.siteId, l.code, l.serialNumber])).toEqual([
      [1, 1, "A-01", "TEMP-1"],
      [2, 2, "A-01", "TEMP-2"],
      [3, 1, "B-01", "TEMP-3"],
    ]);
    expect((await store.reservations.list()).map((r) => [r.id, r.liftCode, r.liftSerialNumber])).toEqual([
      [12, "B-01", "TEMP-3"],
      [11, "A-01", "TEMP-1"],
    ]);
  });

  it("升級後車號可以空著", async () => {
    await seedBeforeSerialNumbers();
    await migrate(db.pool);
    const store = createMariaDbStore(db.pool);

    const a = await store.lifts.insert({ siteId: 1, serialNumber: "SN-100", code: null, name: "新車", note: "", status: "available" });
    const b = await store.lifts.insert({ siteId: 1, serialNumber: "SN-101", code: null, name: "新車二", note: "", status: "available" });
    expect([a.code, b.code]).toEqual([null, null]);
  });

  it("升級後，換廠區取消的日子可以記下原因", async () => {
    await seedBeforeSerialNumbers();
    await migrate(db.pool);
    const store = createMariaDbStore(db.pool);

    const done = await store.reservations.cancelDays(11, { from: "2026-12-15", to: "2026-12-15" }, {
      at: new Date("2026-12-14T01:00:00.000Z"),
      by: { type: "admin", adminId: 1 },
      reason: "lift_moved",
    });
    expect(done.map((d) => [d.date, d.cancelReason])).toEqual([["2026-12-15", "lift_moved"]]);
  });

  it("中途失敗後重新套用，可以從頭再跑一次", async () => {
    await seedBeforeSerialNumbers();
    const pending = migrations.find((m) => m.id === "0013_lift_serial_number")!;
    for (const sql of pending.statements.slice(0, 3)) await db.pool.query(sql);

    await migrate(db.pool);

    const store = createMariaDbStore(db.pool);
    expect((await store.lifts.list()).map((l) => l.serialNumber)).toEqual(["TEMP-1", "TEMP-2", "TEMP-3"]);
    expect((await store.reservations.list()).map((r) => r.liftSerialNumber)).toEqual(["TEMP-3", "TEMP-1"]);
  });
});

describe("migration 0014_user_reserves_multiple_lifts", () => {
  beforeEach(async () => {
    await migrateUntil("0013_lift_serial_number");
  });

  afterAll(async () => {
    await migrate(db.pool);
    await db.reset();
  });

  async function dayIndexes(): Promise<string[]> {
    const [rows] = await db.pool.query(
      `SELECT DISTINCT index_name AS name FROM information_schema.statistics
       WHERE table_schema = DATABASE() AND table_name = 'reservation_days' ORDER BY index_name`,
    );
    return (rows as { name: string }[]).map((r) => r.name);
  }

  it("拿掉一人一天的唯一索引，保留一車一天的唯一索引；重跑也不出錯", async () => {
    await migrate(db.pool);

    const indexes = await dayIndexes();
    expect(indexes).toContain("uq_reservation_days_lift_date");
    expect(indexes).toContain("idx_reservation_days_user_date");
    expect(indexes).not.toContain("uq_reservation_days_user_date");
    const pending = migrations.find((m) => m.id === "0014_user_reserves_multiple_lifts")!;
    for (const sql of pending.statements) await db.pool.query(sql);
    expect(await dayIndexes()).toEqual(indexes);
  });
});

describe("migration 0018_reservation_notifications_reserved", () => {
  beforeEach(async () => {
    await migrateUntil("0017_reservation_notifications");
  });

  afterAll(async () => {
    await migrate(db.pool);
    await db.reset();
  });

  async function eventColumn() {
    const [rows] = await db.pool.query<(RowDataPacket & { type: string; nullable: string })[]>(
      `SELECT column_type AS type, is_nullable AS nullable FROM information_schema.columns
       WHERE table_schema = DATABASE() AND table_name = 'reservation_notifications' AND column_name = 'event'`,
    );
    return rows[0];
  }

  it("事件 ENUM 只在最後加上 reserved，既有的值、順序和紀錄不變；升級後可以記「預約成功」", async () => {
    const store = createMariaDbStore(db.pool);
    const at = new Date("2026-12-22T06:30:00.000Z");
    const siteId = (await store.sites.insert({ name: "北廠", status: "active" })).id;
    const lift = await store.lifts.insert({ siteId, serialNumber: "SN-1", code: "A-01", name: "一號車", note: "", status: "available" });
    const user = await store.users.insert({ lineUserId: "U1", name: "王小明", status: "active", role: "user", note: "", createdAt: at });
    const book = async (date: string) =>
      (
        await store.reservations.insert({
          startDate: date,
          endDate: date,
          liftId: lift.id,
          siteId,
          liftCode: "A-01",
          liftSerialNumber: "SN-1",
          userId: user.id,
          createdAt: at,
          createdBy: { type: "admin", adminId: 1 },
          note: "",
        })
      ).id;
    const [first, second, third] = [await book("2026-12-24"), await book("2026-12-25"), await book("2026-12-26")];
    await store.reservationNotifications.insert([
      { reservationId: first, event: "cancelled", result: "sent", occurredAt: at },
      { reservationId: second, event: "reassigned", result: "failed", occurredAt: at },
    ]);
    const before = await store.reservationNotifications.latest([first, second]);
    expect(await eventColumn()).toEqual(expect.objectContaining({ type: "enum('cancelled','reassigned')", nullable: "NO" }));

    await migrate(db.pool);

    expect(await eventColumn()).toEqual(expect.objectContaining({ type: "enum('cancelled','reassigned','reserved')", nullable: "NO" }));
    expect(await store.reservationNotifications.latest([first, second])).toEqual(before);
    await store.reservationNotifications.insert([{ reservationId: third, event: "reserved", result: "sent", occurredAt: at }]);
    expect(await store.reservationNotifications.latest([third])).toEqual([expect.objectContaining({ event: "reserved", result: "sent" })]);
  });
});

describe("migration 0019_lift_serial_number_repeatable", () => {
  beforeEach(async () => {
    await migrateUntil("0018_reservation_notifications_reserved");
  });

  afterAll(async () => {
    await migrate(db.pool);
    await db.reset();
  });

  /** 0018 時的資料：北廠一台使用中、一台已除役的車，已除役的車有一筆過去的預約 */
  async function seedLifts() {
    await db.pool.query(`INSERT INTO sites (id, name) VALUES (1, '北廠')`);
    await db.pool.query(
      `INSERT INTO lifts (id, site_id, serial_number, code, name, note, status) VALUES
       (1, 1, 'SN-1', 'A-01', '一號車', '停在 B1', 'available'), (2, 1, 'SN-2', 'A-02', '舊車', '', 'retired')`,
    );
    await db.pool.query(
      `INSERT INTO users (id, line_user_id, name, status, note, created_at) VALUES (1, 'U1', '王小明', 'active', '', NOW(3))`,
    );
    await db.pool.query(
      `INSERT INTO reservations (id, start_date, end_date, lift_id, site_id, lift_code, lift_serial_number, user_id, created_at, created_by_type, created_by_id, note)
       VALUES (11, '2026-12-01', '2026-12-01', 2, 1, 'A-02', 'SN-2', 1, NOW(3), 'user', 1, '')`,
    );
    await db.pool.query(
      `INSERT INTO reservation_days (reservation_id, date, lift_id, site_id, user_id, status) VALUES (11, '2026-12-01', 2, 1, 1, 'active')`,
    );
  }

  /** 自走車和預約的整列內容 */
  async function rows() {
    const [lifts] = await db.pool.query("SELECT * FROM lifts ORDER BY id");
    const [reservations] = await db.pool.query("SELECT * FROM reservations ORDER BY id");
    const [days] = await db.pool.query("SELECT * FROM reservation_days ORDER BY reservation_id, date");
    return { lifts, reservations, days };
  }

  async function liftIndexes(): Promise<string[]> {
    const [found] = await db.pool.query<(RowDataPacket & { name: string })[]>(
      `SELECT DISTINCT index_name AS name FROM information_schema.statistics
       WHERE table_schema = DATABASE() AND table_name = 'lifts' ORDER BY index_name`,
    );
    return found.map((r) => r.name);
  }

  async function serialNumberColumn() {
    const [found] = await db.pool.query<RowDataPacket[]>(
      `SELECT column_type AS type, is_nullable AS nullable, collation_name AS collation FROM information_schema.columns
       WHERE table_schema = DATABASE() AND table_name = 'lifts' AND column_name = 'serial_number'`,
    );
    return found[0];
  }

  it("只拿掉出廠序號的唯一索引，欄位和現有資料不變；已有資料時重跑也不出錯", async () => {
    await seedLifts();
    const [dataBefore, indexesBefore, columnBefore] = [await rows(), await liftIndexes(), await serialNumberColumn()];
    expect(indexesBefore).toContain("uq_lifts_serial_number");

    // 只套用 0019（後面的 migration 會再加欄位和索引），重跑一次
    const added = migrations.find((m) => m.id === "0019_lift_serial_number_repeatable")!;
    for (let i = 0; i < 2; i++) for (const sql of added.statements) await db.pool.query(sql);

    expect(await liftIndexes()).toEqual(indexesBefore.filter((name) => name !== "uq_lifts_serial_number"));
    expect(await serialNumberColumn()).toEqual(columnBefore);
    expect(await rows()).toEqual(dataBefore);
  });

  it("升級後可以存入和現有的車同序號的車；同一廠區內車號仍然不能重複", async () => {
    await seedLifts();
    await migrate(db.pool);
    const store = createMariaDbStore(db.pool);

    const again = await store.lifts.insert({ siteId: 1, serialNumber: "SN-2", code: null, name: "新車", note: "", status: "available" });

    expect((await store.lifts.listBySerialNumber("SN-2")).map((l) => [l.id, l.status])).toEqual([[2, "retired"], [again.id, "available"]]);
    await expect(
      store.lifts.insert({ siteId: 1, serialNumber: "SN-3", code: "A-02", name: "重複", note: "", status: "available" }),
    ).rejects.toMatchObject({ field: "code" });
  });
});

describe("migration 0020_lift_serial_number_unique_per_site", () => {
  beforeEach(async () => {
    await migrateUntil("0019_lift_serial_number_repeatable");
    await db.pool.query(`INSERT INTO sites (id, name) VALUES (1, '北廠'), (2, '南廠')`);
  });

  afterAll(async () => {
    await migrate(db.pool);
    await db.reset();
  });

  /** 自走車的整列內容（不含新加的 active_flag） */
  async function liftRows() {
    const [rows] = await db.pool.query<RowDataPacket[]>("SELECT id, site_id, serial_number, code, name, note, status FROM lifts ORDER BY id");
    return rows;
  }

  async function siteSerialIndex() {
    const [found] = await db.pool.query<RowDataPacket[]>(
      `SELECT column_name AS col, non_unique AS nonUnique FROM information_schema.statistics
       WHERE table_schema = DATABASE() AND table_name = 'lifts' AND index_name = 'uq_lifts_site_serial' ORDER BY seq_in_index`,
    );
    return found.map((r) => [r.col, Number(r.nonUnique)]);
  }

  it("跨廠區、已除役的同序號不衝突：加上 active_flag 和唯一索引，資料不變；重跑也不出錯", async () => {
    await db.pool.query(
      `INSERT INTO lifts (id, site_id, serial_number, code, name, note, status) VALUES
       (1, 1, 'SN-1', 'A-01', '一號車', '', 'available'), (2, 1, 'SN-1', 'A-02', '舊車', '', 'retired'),
       (3, 2, 'SN-1', 'S-01', '南廠車', '', 'maintenance'), (4, 1, 'SN-2', NULL, '新車', '', 'available')`,
    );
    const before = await liftRows();

    await migrate(db.pool);
    const added = migrations.find((m) => m.id === "0020_lift_serial_number_unique_per_site")!;
    for (const sql of added.statements) await db.pool.query(sql);

    expect(await liftRows()).toEqual(before);
    expect(await siteSerialIndex()).toEqual([["site_id", 0], ["serial_number", 0], ["active_flag", 0]]);
    const [flags] = await db.pool.query<RowDataPacket[]>("SELECT id, active_flag AS flag FROM lifts ORDER BY id");
    expect(flags.map((r) => [r.id, r.flag])).toEqual([[1, 1], [2, null], [3, 1], [4, 1]]);
  });

  it("現有資料同廠區有未除役的重複序號時失敗，寫出廠區和序號，不改資料、不加索引", async () => {
    await db.pool.query(
      `INSERT INTO lifts (id, site_id, serial_number, code, name, note, status) VALUES
       (1, 1, 'SN-1', 'A-01', 'a', '', 'available'), (2, 1, 'SN-1', NULL, 'b', '', 'maintenance'),
       (3, 2, 'SN-7', 'S-01', 'c', '', 'available'), (4, 2, 'SN-7', 'S-02', 'd', '', 'available'),
       (5, 2, 'SN-8', 'S-03', 'e', '', 'available'), (6, 2, 'SN-8', 'S-04', 'f', '', 'retired')`,
    );
    const before = await liftRows();

    await expect(migrate(db.pool)).rejects.toMatchObject({
      sqlMessage: "同一廠區有未除役的自走車出廠序號重複，請先處理：北廠 SN-1、南廠 SN-7",
    });
    expect(await liftRows()).toEqual(before);
    expect(await siteSerialIndex()).toEqual([]);
    const [applied] = await db.pool.query<RowDataPacket[]>("SELECT id FROM schema_migrations WHERE id = '0020_lift_serial_number_unique_per_site'");
    expect(applied).toEqual([]);
  });

  it("升級後同廠區未除役的重複序號被擋下，分得出車號重複和出廠序號重複；除役後可以再放進同序號的車", async () => {
    await migrate(db.pool);
    const store = createMariaDbStore(db.pool);
    const first = await store.lifts.insert({ siteId: 1, serialNumber: "SN-1", code: "A-01", name: "a", note: "", status: "available" });

    await expect(
      store.lifts.insert({ siteId: 1, serialNumber: "SN-1", code: "A-02", name: "b", note: "", status: "available" }),
    ).rejects.toMatchObject({ field: "serialNumber" });
    await expect(
      store.lifts.insert({ siteId: 1, serialNumber: "SN-2", code: "A-01", name: "b", note: "", status: "available" }),
    ).rejects.toMatchObject({ field: "code" });
    await store.lifts.update(first.id, { status: "retired" });
    await expect(
      store.lifts.insert({ siteId: 1, serialNumber: "SN-1", code: "A-02", name: "b", note: "", status: "available" }),
    ).resolves.toMatchObject({ serialNumber: "SN-1" });
  });
});
