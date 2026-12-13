import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["mysql2"],
  // 代理人說明集中在 CLAUDE.md；不要讓 next dev 自動產生 AGENTS.md
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default nextConfig;
