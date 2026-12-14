import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

const alias = { "@": fileURLToPath(new URL("./src", import.meta.url)) };

/**
 * 整合測試要連的資料庫：環境變數優先，其次是 .env（scripts/worktree-setup.sh 會依 worktree 寫入），
 * 都沒有時由 src/db/test-database.ts 使用預設值。只讀這一個 key，不把 .env 的其他設定帶進測試。
 */
function testDatabaseEnv(): Record<string, string> {
  if (process.env.TEST_DATABASE_URL) return { TEST_DATABASE_URL: process.env.TEST_DATABASE_URL };
  const envFile = fileURLToPath(new URL("./.env", import.meta.url));
  if (!existsSync(envFile)) return {};
  const url = parseEnv(readFileSync(envFile, "utf8")).TEST_DATABASE_URL;
  return url ? { TEST_DATABASE_URL: url } : {};
}

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: "unit",
          include: ["src/**/*.test.ts"],
          exclude: ["src/**/*.int.test.ts"],
        },
      },
      {
        resolve: { alias },
        test: {
          name: "integration",
          include: ["src/**/*.int.test.ts"],
          // 整合測試共用同一個資料庫，依序執行避免互相干擾
          fileParallelism: false,
          env: testDatabaseEnv(),
        },
      },
    ],
  },
});
