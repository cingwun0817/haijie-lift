import type { NextConfig } from "next";
import { appBaseUrl } from "./src/lib/app-url";

/** 透過 cloudflared 用 APP_BASE_URL 開平台時，next dev 預設會擋下非 localhost 來源的開發資源（例如 HMR） */
const baseUrl = appBaseUrl();
const publicHost = baseUrl ? new URL(baseUrl).hostname : null;

const nextConfig: NextConfig = {
  serverExternalPackages: ["mysql2"],
  // 代理人說明集中在 CLAUDE.md；不要讓 next dev 自動產生 AGENTS.md
  agentRules: false,
  experimental: { agentUpgrade: false },
  ...(publicHost ? { allowedDevOrigins: [publicHost] } : {}),
};

export default nextConfig;
