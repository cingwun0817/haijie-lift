// 關閉開發模式（例如透過 cloudflared 把平台公開到網路上）時，不能沿用 repo 裡公開的預設值：
// 知道預設的 SESSION_SECRET 就能自己簽出登入 cookie，知道預設的系統管理員密碼就能登入。
// 這些預設值寫在 docker-compose.yml，repo 是公開的。

import { devModeEnabled } from "@/line/dev-mode";
import type { Store } from "@/reservation/store";
import { verifyPassword } from "./password";

/** docker-compose.yml 裡的開發用預設值 */
export const DEV_SESSION_SECRET = "dev-only-session-secret-change-me-0123456789";
export const DEV_ADMIN_PASSWORD = "admin-dev-password";
const DEV_ADMIN_USERNAME = "admin";

type Env = Partial<Record<"DEV_MODE" | "NODE_ENV" | "SESSION_SECRET" | "ADMIN_USERNAME", string>>;

/** 開發模式關閉時，列出仍在用公開預設值的地方和修法；開發模式開著時一律是空的。 */
export async function publicDefaultProblems(store: Store, env: Env = process.env): Promise<string[]> {
  if (devModeEnabled(env)) return [];
  const problems: string[] = [];

  if (env.SESSION_SECRET === DEV_SESSION_SECRET) {
    problems.push("SESSION_SECRET 是 repo 裡公開的預設值：用 `openssl rand -base64 48` 產生一個新的，寫進 .env 的 SESSION_SECRET。");
  }

  // v1 只有一位系統管理員；帳號可能是建立時的 ADMIN_USERNAME，也可能是預設的 admin
  const usernames = [...new Set([env.ADMIN_USERNAME, DEV_ADMIN_USERNAME].filter((u): u is string => Boolean(u)))];
  for (const username of usernames) {
    const admin = await store.admins.findByUsername(username);
    if (admin && (await verifyPassword(DEV_ADMIN_PASSWORD, admin.passwordHash))) {
      problems.push(
        `系統管理員 ${username} 的密碼仍是 repo 裡公開的預設值。ADMIN_PASSWORD 只在第一次建立系統管理員時生效，` +
          "改了 .env 也不會更新已存在的帳號，目前也沒有改密碼的功能：先在 .env 設好新的 ADMIN_PASSWORD，" +
          "再執行 `docker compose down -v` 重建（會清空資料庫裡的所有資料）。",
      );
    }
  }
  return problems;
}

/** 啟動時檢查：開發模式關閉又沿用公開的預設值時，記錄修法並拒絕啟動。 */
export async function assertNoPublicDefaults(store: Store, env: Env = process.env): Promise<void> {
  const problems = await publicDefaultProblems(store, env);
  if (problems.length === 0) return;
  const message = ["開發模式已關閉，但仍在用公開的預設值，拒絕啟動：", ...problems.map((p) => `- ${p}`)].join("\n");
  console.error(`[bootstrap] ${message}`);
  throw new Error(message);
}
