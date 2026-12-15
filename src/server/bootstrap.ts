import { ensureAdmin } from "@/auth/admin";
import { assertNoPublicDefaults } from "@/auth/insecure-defaults";
import { sessionSecret } from "@/auth/session-token";
import { migrate } from "@/db/migrations";
import { assertDevModeAllowed, devModeEnabled } from "@/line/dev-mode";
import type { Store } from "@/reservation/store";
import { app } from "./app";

/** 伺服器啟動時執行：建立資料表結構，並在第一次啟動時建立系統管理員帳號；開發模式關閉時檢查沒有沿用公開的預設值。 */
export async function bootstrap(): Promise<void> {
  sessionSecret(); // 及早檢查設定
  assertDevModeAllowed();
  if (devModeEnabled()) console.log("[bootstrap] 開發模式已開啟：LINE 模擬器在 /dev/line");
  const { pool, store } = app();
  await migrate(pool);

  await ensureSystemAdmin(store);
  // 開發模式關閉時，不能沿用 repo 裡公開的 SESSION_SECRET 和系統管理員密碼
  await assertNoPublicDefaults(store);
}

async function ensureSystemAdmin(store: Store): Promise<void> {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) {
    if ((await store.admins.count()) === 0) {
      throw new Error("尚未建立系統管理員：請設定 ADMIN_USERNAME 與 ADMIN_PASSWORD");
    }
    return;
  }
  if ((await ensureAdmin(store, username, password)) === "created") {
    console.log(`[bootstrap] 已建立系統管理員帳號：${username}`);
  }
}
