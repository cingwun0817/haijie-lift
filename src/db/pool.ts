import mysql, { type Pool } from "mysql2/promise";

/** 建立 MariaDB 連線池。時間一律以 UTC 讀寫。 */
export function createPool(url: string): Pool {
  return mysql.createPool({
    uri: url,
    timezone: "Z",
    dateStrings: false,
    connectionLimit: 10,
    // 每條新連線都把 session 時區設為 UTC，讓 CURRENT_TIMESTAMP 也是 UTC
    // （mysql2 的 timezone 只影響 JS Date 的轉換）
  }).on("connection", (conn) => {
    conn.query("SET time_zone = '+00:00'");
  });
}
