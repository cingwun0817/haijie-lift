import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pingDatabase } from "@/db/health-checks";
import { createPool } from "@/db/pool";
import { openTestDatabase } from "@/db/test-database";
import { createHealthCheck } from "./health";

const db = openTestDatabase();

beforeAll(() => db.reset());
afterAll(() => db.close());

/** 開發模式：不呼叫 LINE API，只看資料庫 */
const deps = {
  env: { DEV_MODE: "true", NODE_ENV: "development" },
  version: "cd3f90e",
  now: () => new Date("2026-12-16T03:40:00Z"),
  uptimeSeconds: () => 12,
  fetch: () => Promise.reject(new Error("不應該呼叫 LINE API")),
};

describe("健康檢查（MariaDB）", () => {
  it("資料庫正常：HTTP 200、status=ok", async () => {
    const health = createHealthCheck({ ...deps, pingDatabase: () => pingDatabase(db.pool) });
    expect(await health.check()).toEqual({
      httpStatus: 200,
      body: {
        status: "ok",
        timestamp: "2026-12-16T11:40:00+08:00",
        version: "cd3f90e",
        uptimeSeconds: 12,
        app: { status: "ok" },
        line: { status: "ok" },
      },
    });
  });

  it("資料庫連不上：HTTP 503、status=down，回應裡沒有資料庫資訊", async () => {
    const unreachable = createPool("mysql://haijie:haijie@127.0.0.1:1/haijie_test");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const health = createHealthCheck({ ...deps, pingDatabase: () => pingDatabase(unreachable) });
      const { httpStatus, body } = await health.check();
      expect(httpStatus).toBe(503);
      expect(body.status).toBe("down");
      expect(Object.keys(body).sort()).toEqual(["app", "line", "status", "timestamp", "uptimeSeconds", "version"]);
      expect(JSON.stringify(body)).not.toMatch(/127\.0\.0\.1|haijie_test|ECONNREFUSED/);
    } finally {
      consoleError.mockRestore();
      await unreachable.end();
    }
  });
});
