import "server-only";
import type { Pool } from "mysql2/promise";
import { createPool } from "@/db/pool";
import { createMariaDbStore } from "@/reservation/mariadb-store";
import { createReservationRules, type ReservationRules } from "@/reservation/rules";
import type { Store } from "@/reservation/store";

type App = { pool: Pool; store: Store; rules: ReservationRules };

// 開發模式的熱重載會重新執行模組；把連線池掛在 globalThis 避免一直開新連線
const globalForApp = globalThis as unknown as { __haijieApp?: App };

/** 應用程式共用的儲存與預約規則模組（MariaDB 版）。 */
export function app(): App {
  if (!globalForApp.__haijieApp) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL 必須設定");
    const pool = createPool(url);
    const store = createMariaDbStore(pool);
    globalForApp.__haijieApp = { pool, store, rules: createReservationRules(store) };
  }
  return globalForApp.__haijieApp;
}
