-- 僅限開發：整合測試用的資料庫
CREATE DATABASE IF NOT EXISTS haijie_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
GRANT ALL PRIVILEGES ON haijie_test.* TO 'haijie'@'%';
FLUSH PRIVILEGES;
