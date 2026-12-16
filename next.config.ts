import { execFileSync } from "node:child_process";
import type { NextConfig } from "next";
import { appBaseUrl } from "./src/lib/app-url";

/** 透過 cloudflared 用 APP_BASE_URL 開平台時，next dev 預設會擋下非 localhost 來源的開發資源（例如 HMR） */
const baseUrl = appBaseUrl();
const publicHost = baseUrl ? new URL(baseUrl).hostname : null;

/** build 時的 git commit（短 SHA），給健康檢查回報部署版本；不在 git 目錄裡（例如開發用的容器）時是 null */
function gitCommit(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}
const buildCommit = gitCommit();

const nextConfig: NextConfig = {
  serverExternalPackages: ["mysql2"],
  // 代理人說明集中在 CLAUDE.md；不要讓 next dev 自動產生 AGENTS.md
  agentRules: false,
  experimental: { agentUpgrade: false },
  ...(publicHost ? { allowedDevOrigins: [publicHost] } : {}),
  // 寫進 build 結果；執行時設定的 APP_VERSION 優先（見 src/server/app.ts）
  ...(buildCommit ? { env: { BUILD_GIT_COMMIT: buildCommit } } : {}),
};

export default nextConfig;
