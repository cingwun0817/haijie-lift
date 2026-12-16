import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { createHealthCheck } from "@/health/health";

// 路由只把請求交給 app() 的健康檢查；這裡換成資料庫正常、開發模式（不呼叫 LINE）的版本。
vi.mock("@/server/app", () => ({
  app: () => ({
    health: createHealthCheck({
      env: { DEV_MODE: "true", NODE_ENV: "development" },
      version: "cd3f90e",
      now: () => new Date("2026-12-16T03:40:00Z"),
      uptimeSeconds: () => 86400,
      pingDatabase: async () => {},
      fetch: async () => new Response("unexpected", { status: 500 }),
    }),
  }),
}));

describe("健康檢查的路徑", () => {
  it("GET /heartbeat 回 200 與健康檢查的 JSON，加上 Cache-Control: no-store", async () => {
    const { GET } = await import("./route");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      status: "ok",
      timestamp: "2026-12-16T11:40:00+08:00",
      version: "cd3f90e",
      uptimeSeconds: 86400,
      app: { status: "ok" },
      line: { status: "ok" },
    });
  });

  it("舊路徑 /api/health 已移除，不再有路由", () => {
    const appDir = fileURLToPath(new URL("..", import.meta.url));
    expect(existsSync(`${appDir}/api/health`)).toBe(false);
  });
});
