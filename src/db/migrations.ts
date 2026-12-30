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
  {
    id: "0006_roles",
    statements: [
      // 角色是使用者身上的屬性（ADR-0001）；既有的人都是使用者
      `ALTER TABLE users
        ADD COLUMN role ENUM('user', 'manager', 'super_manager') NOT NULL DEFAULT 'user' AFTER status`,
      // 操作紀錄記下操作當時的角色與操作管道。既有紀錄：系統管理員（actor_type = 'admin'）只會在平台操作，
      // 使用者在這之前只能在聊天室操作，而且都還是使用者
      `ALTER TABLE audit_log
        ADD COLUMN actor_role ENUM('user', 'manager', 'super_manager', 'system_admin') NULL AFTER actor_id,
        ADD COLUMN channel ENUM('chat', 'platform') NULL AFTER actor_role`,
      `UPDATE audit_log SET
        actor_role = IF(actor_type = 'admin', 'system_admin', 'user'),
        channel = IF(actor_type = 'admin', 'platform', 'chat')
       WHERE actor_role IS NULL OR channel IS NULL`,
      `ALTER TABLE audit_log
        MODIFY actor_role ENUM('user', 'manager', 'super_manager', 'system_admin') NOT NULL,
        MODIFY channel ENUM('chat', 'platform') NOT NULL`,
    ],
  },
  {
    id: "0007_user_phone_trade",
    statements: [
      // 既有的使用者沒有電話和工種，所以可以是 NULL；他們點選單時會被引導補填
      `ALTER TABLE users
        ADD COLUMN phone VARCHAR(20) NULL AFTER name,
        ADD COLUMN trade ENUM('partition', 'square_tube', 'grouting', 'putty') NULL AFTER phone`,
      // 首次加入時還沒填完的名字和電話；三項都填完、建立使用者後刪除
      `CREATE TABLE registration_drafts (
        line_user_id VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        phone VARCHAR(20) NULL,
        updated_at DATETIME(3) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    id: "0008_sites",
    // 和 0006_roles、0007_user_phone_trade 平行開發，id 接在最後；彼此互不相依
    // 廠區：每台自走車都屬於一個廠區，編號改成在同一廠區內唯一；預約記下預約當時的廠區。
    // 已經有資料的資料庫：先建立一個「預設廠區」，把既有的自走車都放進去，
    // 既有的預約記為那台車的廠區，最後才把欄位改成必填。
    // 每一步都寫成可以重跑：中途失敗（DDL 無法撤回）時，重新啟動會從頭再套用一次。
    statements: [
      `CREATE TABLE IF NOT EXISTS sites (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        status ENUM('active', 'disabled') NOT NULL DEFAULT 'active',
        created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        UNIQUE KEY uq_sites_name (name)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `ALTER TABLE lifts ADD COLUMN IF NOT EXISTS site_id INT UNSIGNED NULL AFTER id`,
      // 只有在還有沒廠區的自走車時才建立預設廠區；空的資料庫不會多出一個廠區
      `INSERT IGNORE INTO sites (name)
        SELECT '預設廠區' FROM DUAL WHERE EXISTS (SELECT 1 FROM lifts WHERE site_id IS NULL)`,
      `UPDATE lifts SET site_id = (SELECT id FROM sites WHERE name = '預設廠區') WHERE site_id IS NULL`,
      `ALTER TABLE lifts
        MODIFY COLUMN site_id INT UNSIGNED NOT NULL,
        DROP INDEX IF EXISTS uq_lifts_code,
        ADD UNIQUE KEY IF NOT EXISTS uq_lifts_site_code (site_id, code)`,
      `ALTER TABLE lifts ADD CONSTRAINT fk_lifts_site FOREIGN KEY IF NOT EXISTS (site_id) REFERENCES sites (id)`,
      `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS site_id INT UNSIGNED NULL AFTER lift_id`,
      `UPDATE reservations r JOIN lifts l ON l.id = r.lift_id SET r.site_id = l.site_id WHERE r.site_id IS NULL`,
      `ALTER TABLE reservations
        MODIFY COLUMN site_id INT UNSIGNED NOT NULL,
        ADD KEY IF NOT EXISTS idx_reservations_site_date (site_id, date)`,
      `ALTER TABLE reservations
        ADD CONSTRAINT fk_reservations_site FOREIGN KEY IF NOT EXISTS (site_id) REFERENCES sites (id)`,
    ],
  },
  {
    id: "0009_repair_reports",
    statements: [
      // 報修：已啟用的使用者對某台自走車的故障回報，狀態為待處理或已處理。
      // site_id 是報修當時自走車所在的廠區；處理人可能是系統管理員（admins），所以不加外鍵
      `CREATE TABLE IF NOT EXISTS repair_reports (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        lift_id INT UNSIGNED NOT NULL,
        site_id INT UNSIGNED NOT NULL,
        reporter_id INT UNSIGNED NOT NULL,
        description TEXT NOT NULL,
        status ENUM('open', 'resolved') NOT NULL DEFAULT 'open',
        created_at DATETIME(3) NOT NULL,
        resolution TEXT NOT NULL,
        resolved_at DATETIME(3) NULL,
        resolved_by_type ENUM('admin', 'user') NULL,
        resolved_by_id INT UNSIGNED NULL,
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        KEY idx_repair_reports_status_site (status, site_id),
        KEY idx_repair_reports_lift (lift_id),
        CONSTRAINT fk_repair_reports_lift FOREIGN KEY (lift_id) REFERENCES lifts (id),
        CONSTRAINT fk_repair_reports_site FOREIGN KEY (site_id) REFERENCES sites (id),
        CONSTRAINT fk_repair_reports_reporter FOREIGN KEY (reporter_id) REFERENCES users (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    id: "0010_reservation_note",
    statements: [
      // 預約的選填備註；既有的預約沒有備註（空字串）
      `ALTER TABLE reservations ADD COLUMN IF NOT EXISTS note TEXT NOT NULL DEFAULT '' AFTER created_by_id`,
    ],
  },
  {
    id: "0011_trade_public_works",
    statements: [
      // 工種新增「工務」：只在 ENUM 最後加一個值，既有的值和順序不變，既有使用者的工種不受影響
      `ALTER TABLE users
        MODIFY trade ENUM('partition', 'square_tube', 'grouting', 'putty', 'public_works') NULL`,
    ],
  },
  {
    id: "0012_reservation_days",
    // 預約改成一段日期，底層保留每天一列（ADR-0002，owner 2026-12-17 核准）：
    // reservations 是一段預約（開始日、結束日、使用者、自走車、廠區、備註、從哪一筆拆出來），
    // reservation_days 是其中的每一天，帶自己的狀態和取消資訊；「一天一車一人」的兩個唯一索引搬到每天的列上。
    // 既有的每一筆預約變成開始日＝結束日的預約，預約編號不變，並建立一列對應的日子，狀態和取消資訊一起搬。
    // 每一步都寫成可以重跑：中途失敗（DDL 無法撤回）時，重新啟動會從頭再套用一次。
    statements: [
      `CREATE TABLE IF NOT EXISTS reservation_days (
        reservation_id INT UNSIGNED NOT NULL,
        date DATE NOT NULL,
        lift_id INT UNSIGNED NOT NULL,
        site_id INT UNSIGNED NOT NULL,
        user_id INT UNSIGNED NOT NULL,
        status ENUM('active', 'cancelled') NOT NULL DEFAULT 'active',
        cancel_reason ENUM('user_cancelled', 'manager_cancelled', 'ended_early', 'maintenance', 'retired', 'user_disabled') NULL,
        cancelled_at DATETIME(3) NULL,
        cancelled_by_type ENUM('admin', 'user') NULL,
        cancelled_by_id INT UNSIGNED NULL,
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        active_flag TINYINT AS (IF(status = 'active', 1, NULL)) PERSISTENT,
        PRIMARY KEY (reservation_id, date),
        UNIQUE KEY uq_reservation_days_lift_date (lift_id, date, active_flag),
        UNIQUE KEY uq_reservation_days_user_date (user_id, date, active_flag),
        KEY idx_reservation_days_date (date),
        KEY idx_reservation_days_site_date (site_id, date),
        CONSTRAINT fk_reservation_days_reservation FOREIGN KEY (reservation_id) REFERENCES reservations (id),
        CONSTRAINT fk_reservation_days_lift FOREIGN KEY (lift_id) REFERENCES lifts (id),
        CONSTRAINT fk_reservation_days_site FOREIGN KEY (site_id) REFERENCES sites (id),
        CONSTRAINT fk_reservation_days_user FOREIGN KEY (user_id) REFERENCES users (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      `ALTER TABLE reservations
        ADD COLUMN IF NOT EXISTS start_date DATE NULL AFTER id,
        ADD COLUMN IF NOT EXISTS end_date DATE NULL AFTER start_date,
        ADD COLUMN IF NOT EXISTS split_from_id INT UNSIGNED NULL AFTER note`,
      // 原本的 date 欄位在最後一步才移除；重跑時它可能已經不在，所以下面兩步只在它還在時執行。
      // 取消的原因：設成維修中、除役、停用連帶取消的，操作紀錄裡記有原因；
      // 其他的，取消者是預約人本人時算使用者取消，否則算管理者取消
      ...whenColumnExists(
        "reservations",
        "date",
        `INSERT INTO reservation_days
          (reservation_id, date, lift_id, site_id, user_id, status, cancel_reason, cancelled_at, cancelled_by_type, cancelled_by_id)
        SELECT r.id, r.date, r.lift_id, r.site_id, r.user_id, r.status,
          IF(r.status = 'active', NULL, COALESCE(
            (SELECT CASE JSON_VALUE(a.summary, '$.reason')
                WHEN 'lift.maintenance_started' THEN 'maintenance'
                WHEN 'lift.retired' THEN 'retired'
                WHEN 'user.disabled' THEN 'user_disabled'
              END
              FROM audit_log a
              WHERE a.action = 'reservation.cancelled' AND a.target_type = 'reservation' AND a.target_id = r.id
              ORDER BY a.id DESC LIMIT 1),
            IF(r.cancelled_by_type = 'user' AND r.cancelled_by_id = r.user_id, 'user_cancelled', 'manager_cancelled'))),
          r.cancelled_at, r.cancelled_by_type, r.cancelled_by_id
        FROM reservations r
        WHERE NOT EXISTS (SELECT 1 FROM reservation_days d WHERE d.reservation_id = r.id)`,
      ),
      ...whenColumnExists("reservations", "date", `UPDATE reservations SET start_date = date, end_date = date WHERE start_date IS NULL`),
      // 外鍵需要索引：先加上新的索引，再拿掉原本以天為單位的索引
      `ALTER TABLE reservations
        MODIFY COLUMN start_date DATE NOT NULL,
        MODIFY COLUMN end_date DATE NOT NULL,
        ADD KEY IF NOT EXISTS idx_reservations_lift (lift_id),
        ADD KEY IF NOT EXISTS idx_reservations_user (user_id),
        ADD KEY IF NOT EXISTS idx_reservations_site_start (site_id, start_date),
        ADD KEY IF NOT EXISTS idx_reservations_range (start_date, end_date)`,
      `ALTER TABLE reservations
        DROP INDEX IF EXISTS uq_reservations_lift_date,
        DROP INDEX IF EXISTS uq_reservations_user_date,
        DROP INDEX IF EXISTS idx_reservations_date,
        DROP INDEX IF EXISTS idx_reservations_site_date`,
      `ALTER TABLE reservations
        DROP COLUMN IF EXISTS active_flag,
        DROP COLUMN IF EXISTS date,
        DROP COLUMN IF EXISTS status,
        DROP COLUMN IF EXISTS cancelled_at,
        DROP COLUMN IF EXISTS cancelled_by_type,
        DROP COLUMN IF EXISTS cancelled_by_id`,
      `ALTER TABLE reservations
        ADD CONSTRAINT fk_reservations_split_from FOREIGN KEY IF NOT EXISTS (split_from_id) REFERENCES reservations (id)`,
    ],
  },
  {
    id: "0013_lift_serial_number",
    // 自走車有兩個編號（owner 2026-12-17 核准）：出廠序號（全系統唯一，已除役的車也算）和車號（原本的 code，
    // 改成可以空著＝待查核，同一廠區內唯一；唯一索引允許多個 NULL，所以兩台待查核的車不衝突）。
    // 既有的車先填暫用的出廠序號 TEMP-<id>，管理者之後再改；預約記下當時的車號和出廠序號，既有預約補上現在的值。
    // 換廠區會取消今天起的日子，取消原因多一個 lift_moved（只在 ENUM 最後加一個值）。
    // 每一步都寫成可以重跑：中途失敗（DDL 無法撤回）時，重新啟動會從頭再套用一次。
    statements: [
      `ALTER TABLE lifts
        ADD COLUMN IF NOT EXISTS serial_number VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL AFTER site_id`,
      `UPDATE lifts SET serial_number = CONCAT('TEMP-', id) WHERE serial_number IS NULL`,
      `ALTER TABLE lifts
        MODIFY COLUMN serial_number VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        MODIFY COLUMN code VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
        ADD UNIQUE KEY IF NOT EXISTS uq_lifts_serial_number (serial_number)`,
      `ALTER TABLE reservations
        ADD COLUMN IF NOT EXISTS lift_code VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL AFTER site_id,
        ADD COLUMN IF NOT EXISTS lift_serial_number VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL AFTER lift_code`,
      `UPDATE reservations r JOIN lifts l ON l.id = r.lift_id
        SET r.lift_code = l.code, r.lift_serial_number = l.serial_number
        WHERE r.lift_serial_number IS NULL`,
      `ALTER TABLE reservations
        MODIFY COLUMN lift_code VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        MODIFY COLUMN lift_serial_number VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL`,
      `ALTER TABLE reservation_days
        MODIFY cancel_reason ENUM('user_cancelled', 'manager_cancelled', 'ended_early', 'maintenance', 'retired', 'user_disabled', 'lift_moved') NULL`,
    ],
  },
  {
    id: "0014_user_reserves_multiple_lifts",
    // 同一位使用者同一天可以預約多台自走車（ADR-0003，owner 2026-12-19 核准）：拿掉每天的列上「一人一天」的唯一索引，
    // 「一台車一天只屬於一個人」（uq_reservation_days_lift_date）保留。不用搬移資料。
    // 外鍵 fk_reservation_days_user 需要以 user_id 開頭的索引：先加上一般索引，再拿掉唯一索引。
    // 每一步都寫成可以重跑。
    statements: [
      `ALTER TABLE reservation_days ADD KEY IF NOT EXISTS idx_reservation_days_user_date (user_id, date)`,
      `ALTER TABLE reservation_days DROP INDEX IF EXISTS uq_reservation_days_user_date`,
    ],
  },
  {
    id: "0015_uncharged_violations",
    // 未充電違規（#116）：工務人員在 LINE 回報某台車沒充電，記給使用日那天預約這台車的人。
    // site_id、lift_code 是回報當時的廠區和車號。撤銷的欄位先預留（#119 使用），撤銷人可能是系統管理員，所以不加外鍵。
    // 「同一台車、同一個使用日最多一筆未撤銷的違規」由 active_flag 的唯一索引把關（撤銷後是 NULL，不互相衝突），
    // 兩個人同時按下確認也只會成立一筆。
    statements: [
      `CREATE TABLE IF NOT EXISTS uncharged_violations (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        lift_id INT UNSIGNED NOT NULL,
        site_id INT UNSIGNED NOT NULL,
        lift_code VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        usage_date DATE NOT NULL,
        user_id INT UNSIGNED NOT NULL,
        reporter_id INT UNSIGNED NOT NULL,
        reported_at DATETIME(3) NOT NULL,
        revoked_at DATETIME(3) NULL,
        revoked_by_type ENUM('admin', 'user') NULL,
        revoked_by_id INT UNSIGNED NULL,
        revoke_reason TEXT NULL,
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        active_flag TINYINT AS (IF(revoked_at IS NULL, 1, NULL)) PERSISTENT,
        UNIQUE KEY uq_uncharged_violations_lift_date (lift_id, usage_date, active_flag),
        KEY idx_uncharged_violations_user_date (user_id, usage_date),
        KEY idx_uncharged_violations_date (usage_date),
        CONSTRAINT fk_uncharged_violations_lift FOREIGN KEY (lift_id) REFERENCES lifts (id),
        CONSTRAINT fk_uncharged_violations_site FOREIGN KEY (site_id) REFERENCES sites (id),
        CONSTRAINT fk_uncharged_violations_user FOREIGN KEY (user_id) REFERENCES users (id),
        CONSTRAINT fk_uncharged_violations_reporter FOREIGN KEY (reporter_id) REFERENCES users (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    id: "0016_uncharged_fines",
    // 罰款收訖（#120）：管理者記錄某位使用者某月（YYYY-MM，台灣時間的自然月）的未充電罰款已經收到，不記金額。
    // 標記的人、取消的人可能是系統管理員，所以不加外鍵。
    // 「每位使用者每月最多一筆有效的標記」由 active_flag 的唯一索引把關（取消後是 NULL，不互相衝突），取消後可以重新標記。
    statements: [
      `CREATE TABLE IF NOT EXISTS uncharged_fines (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        user_id INT UNSIGNED NOT NULL,
        month CHAR(7) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
        note TEXT NOT NULL,
        marked_at DATETIME(3) NOT NULL,
        marked_by_type ENUM('admin', 'user') NOT NULL,
        marked_by_id INT UNSIGNED NOT NULL,
        cancelled_at DATETIME(3) NULL,
        cancelled_by_type ENUM('admin', 'user') NULL,
        cancelled_by_id INT UNSIGNED NULL,
        cancel_reason TEXT NULL,
        updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
        active_flag TINYINT AS (IF(cancelled_at IS NULL, 1, NULL)) PERSISTENT,
        UNIQUE KEY uq_uncharged_fines_user_month (user_id, month, active_flag),
        KEY idx_uncharged_fines_month (month),
        CONSTRAINT fk_uncharged_fines_user FOREIGN KEY (user_id) REFERENCES users (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    id: "0017_reservation_notifications",
    // 預約的 LINE 通知發送紀錄（#168、#170）：每次通知、每一筆受影響的預約各一列，只新增、不修改。
    // 「最近一次」是同一筆預約裡 id 最大的那一列，用 (reservation_id, id) 的索引找。
    statements: [
      `CREATE TABLE IF NOT EXISTS reservation_notifications (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        reservation_id INT UNSIGNED NOT NULL,
        event ENUM('cancelled', 'reassigned') NOT NULL,
        result ENUM('sent', 'failed', 'skipped_self') NOT NULL,
        occurred_at DATETIME(3) NOT NULL,
        KEY idx_reservation_notifications_reservation (reservation_id, id),
        CONSTRAINT fk_reservation_notifications_reservation
          FOREIGN KEY (reservation_id) REFERENCES reservations (id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ],
  },
  {
    id: "0018_reservation_notifications_reserved",
    // 管理者補登也發送 LINE 通知（#202）：事件在最後加「預約成功」（reserved），既有的值、順序和紀錄不變。
    statements: [
      `ALTER TABLE reservation_notifications
        MODIFY event ENUM('cancelled', 'reassigned', 'reserved') NOT NULL`,
    ],
  },
  {
    id: "0019_lift_serial_number_repeatable",
    // 出廠序號可以重複（#248、#249，owner 2026-12-23 核准）：車子是租的，還車除役後可能再拿到同序號的車，當成新的一台。
    // 只拿掉全系統唯一的索引，欄位和資料不變；同一廠區內車號的唯一索引照舊。
    statements: ["ALTER TABLE lifts DROP INDEX IF EXISTS uq_lifts_serial_number"],
  },
  {
    id: "0020_lift_serial_number_unique_per_site",
    // 同一廠區內未除役的自走車出廠序號不能重複（#259、#261，owner 2026-12-30 同意）：跨廠區可以重複，已除役的車不算。
    // active_flag 對已除役的車是 NULL，不參與唯一性約束（寫法比照 uncharged_violations）。
    // 加索引前不改任何資料：現有資料已經有同廠區未除役的重複序號時，先用 SIGNAL 寫出是哪個廠區、哪個序號並失敗，
    // 要先人工處理（#260）。MariaDB 的 DDL 會隱含提交，失敗時 active_flag 欄位可能已經加上，重跑時 IF NOT EXISTS 會略過。
    statements: [
      `BEGIN NOT ATOMIC
        DECLARE duplicated TEXT DEFAULT NULL;
        SELECT GROUP_CONCAT(CONCAT(s.name, ' ', d.serial_number) ORDER BY s.name, d.serial_number SEPARATOR '、') INTO duplicated
          FROM (
            SELECT site_id, serial_number FROM lifts WHERE status <> 'retired'
            GROUP BY site_id, serial_number HAVING COUNT(*) > 1
          ) d JOIN sites s ON s.id = d.site_id;
        IF duplicated IS NOT NULL THEN
          SET duplicated = LEFT(CONCAT('同一廠區有未除役的自走車出廠序號重複，請先處理：', duplicated), 500);
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = duplicated;
        END IF;
      END`,
      `ALTER TABLE lifts
        ADD COLUMN IF NOT EXISTS active_flag TINYINT AS (IF(status = 'retired', NULL, 1)) PERSISTENT`,
      `ALTER TABLE lifts
        ADD UNIQUE KEY IF NOT EXISTS uq_lifts_site_serial (site_id, serial_number, active_flag)`,
    ],
  },
];

/**
 * 只在資料表還有這個欄位時執行 sql（給可以重跑的 migration 用；sql 裡的單引號會跳脫）。
 * EXECUTE IMMEDIATE 的參數不能有子查詢，所以先把要執行的 SQL 放進連線的變數；兩句要在同一個連線上依序執行。
 */
function whenColumnExists(table: string, column: string, sql: string): string[] {
  return [
    `SET @haijie_migration_sql = (
      SELECT IF(COUNT(*) > 0, '${sql.replace(/'/g, "''")}', 'DO 0')
      FROM information_schema.columns
      WHERE table_schema = DATABASE() AND table_name = '${table}' AND column_name = '${column}')`,
    "EXECUTE IMMEDIATE @haijie_migration_sql",
  ];
}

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
