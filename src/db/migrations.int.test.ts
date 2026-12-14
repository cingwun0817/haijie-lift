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
    const [reservation] = await store.reservations.listActive({ from: "2026-12-14", to: "2026-12-14" });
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

    await store.lifts.insert({ siteId: south.id, code: "A-01", name: "南廠一號", note: "", status: "available" });
    await expect(
      store.lifts.insert({ siteId: defaultSite.id, code: "A-01", name: "重複", note: "", status: "available" }),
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
    const [reservation] = await store.reservations.listActive({ from: "2026-12-14", to: "2026-12-14" });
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
    const [existing] = await store.reservations.listActive({ from: "2026-12-14", to: "2026-12-14" });
    expect(existing).toMatchObject({ date: "2026-12-14", liftId: 1, userId: 1, note: "" });
    const created = await store.reservations.insert({
      date: "2026-12-15",
      liftId: 1,
      siteId: 1,
      userId: 1,
      createdAt: new Date("2026-12-13T01:00:00.000Z"),
      createdBy: { type: "user", userId: 1 },
      note: "早上 7 點到場",
    });
    expect((await store.reservations.findById(created.id))?.note).toBe("早上 7 點到場");
  });
});
