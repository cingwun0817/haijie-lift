import { createPool } from "./pool";
import { migrate } from "./migrations";

const DEFAULT_TEST_DATABASE_URL = "mysql://haijie:haijie@127.0.0.1:3306/haijie_test";

/**
 * 整合測試用的資料庫連線。預設連到 docker compose 的 haijie_test，
 * 可用 TEST_DATABASE_URL 覆寫。reset() 會清空所有資料表。
 */
export function openTestDatabase() {
  const url = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  if (!/\/[^/]*test[^/]*$/.test(new URL(url).pathname)) {
    throw new Error(`整合測試只能連到名稱含有 test 的資料庫：${url}`);
  }
  const pool = createPool(url);
  let migrated: Promise<void> | null = null;

  return {
    pool,
    async reset() {
      migrated ??= migrate(pool);
      await migrated;
      for (const table of ["audit_log", "users", "lifts", "admins"]) {
        await pool.query(`TRUNCATE TABLE ${table}`);
      }
    },
    close: () => pool.end(),
  };
}
