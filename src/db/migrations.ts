import type { Pool } from "mysql2/promise";

/**
 * 資料表結構。啟動時依序套用尚未執行過的 migration，已執行的記錄在 schema_migrations。
 * 新增結構時只能往後加新的 migration，不要修改已經發佈的。
 *
 * 編號、帳號使用 utf8mb4_bin：區分大小寫與尾端空白，和記憶體版儲存的比較方式一致。
 * 時間一律以 UTC 存放於 DATETIME(3)。
 */
export const migrations: { id: string; statements: string[] }[] = [
  {
    id: "0001_init",
    statements: [
      `CREATE TABLE lifts (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        code VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        name VARCHAR(255) NOT NULL,
        note TEXT NOT NULL,
        status ENUM('available', 'maintenance', 'retired') NOT NULL DEFAULT 'available',
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        UNIQUE KEY uq_lifts_code (code)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE admins (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        UNIQUE KEY uq_admins_username (username)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `CREATE TABLE audit_log (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        occurred_at DATETIME(3) NOT NULL,
        actor_type ENUM('admin', 'user') NOT NULL,
        actor_id INT UNSIGNED NOT NULL,
        action VARCHAR(64) NOT NULL,
        target_type VARCHAR(32) NOT NULL,
        target_id INT UNSIGNED NOT NULL,
        summary JSON NOT NULL,
        KEY idx_audit_log_occurred_at (occurred_at),
        KEY idx_audit_log_target (target_type, target_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    id: "0002_users",
    statements: [
      `CREATE TABLE users (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        line_user_id VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        name VARCHAR(100) NOT NULL,
        status ENUM('pending', 'active', 'disabled') NOT NULL DEFAULT 'pending',
        note TEXT NOT NULL,
        created_at DATETIME(3) NOT NULL,
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        UNIQUE KEY uq_users_line_user_id (line_user_id),
        KEY idx_users_status (status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    id: "0003_reservations",
    statements: [
      // 一天一車一人：只有有效預約參與唯一性約束。active_flag 對已取消的預約是 NULL，
      // 而唯一索引允許多個 NULL，所以已取消的預約不會擋住同一天的新預約。
      `CREATE TABLE reservations (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        date DATE NOT NULL,
        lift_id INT UNSIGNED NOT NULL,
        user_id INT UNSIGNED NOT NULL,
        status ENUM('active', 'cancelled') NOT NULL DEFAULT 'active',
        created_at DATETIME(3) NOT NULL,
        created_by_type ENUM('admin', 'user') NOT NULL,
        created_by_id INT UNSIGNED NOT NULL,
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        active_flag TINYINT AS (IF(status = 'active', 1, NULL)) PERSISTENT,
        UNIQUE KEY uq_reservations_lift_date (lift_id, date, active_flag),
        UNIQUE KEY uq_reservations_user_date (user_id, date, active_flag),
        KEY idx_reservations_date (date),
        CONSTRAINT fk_reservations_lift FOREIGN KEY (lift_id) REFERENCES lifts (id),
        CONSTRAINT fk_reservations_user FOREIGN KEY (user_id) REFERENCES users (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    id: "0004_reservation_cancellation",
    statements: [
      // 取消採軟刪除：記下取消的時間和操作者；有效預約這三欄是 NULL
      `ALTER TABLE reservations
        ADD COLUMN cancelled_at DATETIME(3) NULL AFTER created_by_id,
        ADD COLUMN cancelled_by_type ENUM('admin', 'user') NULL AFTER cancelled_at,
        ADD COLUMN cancelled_by_id INT UNSIGNED NULL AFTER cancelled_by_type`,
    ],
  },
];

/** 套用尚未執行的 migration。可重複呼叫。 */
export async function migrate(pool: Pool): Promise<void> {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id VARCHAR(128) PRIMARY KEY,
    applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
  ) ENGINE=InnoDB`);

  const conn = await pool.getConnection();
  try {
    // 避免多個程序同時啟動時重複套用
    await conn.query("SELECT GET_LOCK('haijie_migrate', 30)");
    const [rows] = await conn.query("SELECT id FROM schema_migrations");
    const applied = new Set((rows as { id: string }[]).map((r) => r.id));
    for (const m of migrations) {
      if (applied.has(m.id)) continue;
      // MariaDB 的 DDL 會隱含提交，無法整批撤回；每個 migration 應保持小而單純
      for (const sql of m.statements) await conn.query(sql);
      await conn.query("INSERT INTO schema_migrations (id) VALUES (?)", [m.id]);
    }
  } finally {
    await conn.query("SELECT RELEASE_LOCK('haijie_migrate')");
    conn.release();
  }
}
