import { ensureAdmin } from "@/auth/admin";
import { sessionSecret } from "@/auth/session-token";
import { migrate } from "@/db/migrations";
import { assertDevModeAllowed, devModeEnabled } from "@/line/dev-mode";
import { app } from "./app";

/** 伺服器啟動時執行：建立資料表結構，並在第一次啟動時建立系統管理員帳號。 */
export async function bootstrap(): Promise<void> {
  sessionSecret(); // 及早檢查設定
  assertDevModeAllowed();
  if (devModeEnabled()) console.log("[bootstrap] 開發模式已開啟：LINE 模擬器在 /dev/line");
  const { pool, store } = app();
  await migrate(pool);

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
