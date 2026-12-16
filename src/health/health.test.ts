import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHealthCheck, healthResponse, type HealthCheckDeps } from "./health";

const ACCESS_TOKEN = "test-access-token-do-not-leak";
const CHANNEL_SECRET = "test-channel-secret-do-not-leak";
const DATABASE_URL = "mysql://haijie:db-password-do-not-leak@127.0.0.1:3306/haijie";
const BOT_INFO_URL = "https://api.line.me/v2/bot/info";
const FIVE_MINUTES = 5 * 60 * 1000;

type Call = { url: string; method: string; authorization: string | null };

/** 假的 LINE API：bot info 依序回傳給定的回應（用完後回 200），並記錄每個請求 */
function fakeLine(...botInfo: (() => Response | Promise<Response>)[]) {
  const calls: Call[] = [];
  const fetch = async (input: string, init: RequestInit): Promise<Response> => {
    calls.push({ url: input, method: init.method ?? "GET", authorization: new Headers(init.headers).get("authorization") });
    if (input !== BOT_INFO_URL) return new Response("not found", { status: 404 });
    const next = botInfo.shift();
    return next ? next() : Response.json({ userId: "Ubot", basicId: "@bot", displayName: "海傑" });
  };
  return { fetch, calls };
}

function setup({ botInfo = [], ...overrides }: Partial<HealthCheckDeps> & { botInfo?: (() => Response | Promise<Response>)[] } = {}) {
  let now = new Date("2026-12-16T03:40:00Z");
  const line = fakeLine(...botInfo);
  const deps: HealthCheckDeps = {
    env: {
      LINE_CHANNEL_SECRET: CHANNEL_SECRET,
      LINE_CHANNEL_ACCESS_TOKEN: ACCESS_TOKEN,
      NODE_ENV: "production",
    },
    version: "cd3f90e",
    now: () => now,
    uptimeSeconds: () => 86400.7,
    pingDatabase: async () => {},
    fetch: line.fetch,
    ...overrides,
  };
  return {
    health: createHealthCheck(deps),
    calls: line.calls,
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
  };
}

const unauthorized = () => Response.json({ message: "Authentication failed due to the following reason: invalid token." }, { status: 401 });

let consoleError: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => consoleError.mockRestore());

describe("健康檢查", () => {
  it("全部正常：HTTP 200、status=ok；只呼叫一次 LINE 的 bot info 驗證 token", async () => {
    const { health, calls } = setup();

    expect(await health.check()).toEqual({
      httpStatus: 200,
      body: {
        status: "ok",
        timestamp: "2026-12-16T11:40:00+08:00",
        version: "cd3f90e",
        uptimeSeconds: 86400,
        app: { status: "ok" },
        line: { status: "ok" },
      },
    });
    expect(calls).toEqual([{ url: BOT_INFO_URL, method: "GET", authorization: `Bearer ${ACCESS_TOKEN}` }]);
  });

  it("HTTP 回應：JSON、狀態碼和檢查結果一致，加上 Cache-Control: no-store", async () => {
    const ok = await healthResponse(setup().health);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(ok.headers.get("content-type")).toContain("application/json");
    expect(await ok.json()).toMatchObject({ status: "ok", line: { status: "ok" } });

    const down = await healthResponse(
      setup({
        pingDatabase: async () => {
          throw new Error("ECONNREFUSED");
        },
      }).health,
    );
    expect(down.status).toBe(503);
    expect(down.headers.get("cache-control")).toBe("no-store");
    expect(await down.json()).toMatchObject({ status: "down" });
  });

  it("取不到部署版本：version 是 null", async () => {
    const { health } = setup({ version: null });
    expect((await health.check()).body.version).toBeNull();
  });

  describe("資料庫", () => {
    it("連不上或逾時：HTTP 503、status=down，回應裡沒有任何資料庫資訊", async () => {
      const { health } = setup({
        pingDatabase: async () => {
          throw new Error(`資料庫查詢逾時（2000 ms 內沒有回應）connect ${DATABASE_URL}`);
        },
      });

      const { httpStatus, body } = await health.check();

      expect(httpStatus).toBe(503);
      expect(body).toEqual({
        status: "down",
        timestamp: "2026-12-16T11:40:00+08:00",
        version: "cd3f90e",
        uptimeSeconds: 86400,
        app: { status: "ok" },
        line: { status: "ok" },
      });
      expect(JSON.stringify(body)).not.toMatch(/db-password|127\.0\.0\.1|逾時|mysql/);
    });

    it("資料庫連不上又遇到 LINE 有問題：仍是 down（down 比 degraded 嚴重）", async () => {
      const { health } = setup({
        botInfo: [unauthorized],
        pingDatabase: async () => {
          throw new Error("ECONNREFUSED");
        },
      });
      const { httpStatus, body } = await health.check();
      expect(httpStatus).toBe(503);
      expect(body.status).toBe("down");
      expect(body.line).toEqual({ status: "degraded" });
    });
  });

  describe("LINE", () => {
    it.each([
      ["沒有設定 LINE_CHANNEL_SECRET", { LINE_CHANNEL_ACCESS_TOKEN: ACCESS_TOKEN }],
      ["沒有設定 LINE_CHANNEL_ACCESS_TOKEN", { LINE_CHANNEL_SECRET: CHANNEL_SECRET }],
      ["access token 只有空白", { LINE_CHANNEL_SECRET: CHANNEL_SECRET, LINE_CHANNEL_ACCESS_TOKEN: "  " }],
    ])("%s：degraded、HTTP 200，不呼叫 LINE API", async (_, lineEnv) => {
      const { health, calls } = setup({ env: { NODE_ENV: "production", ...lineEnv } });
      const { httpStatus, body } = await health.check();
      expect(httpStatus).toBe(200);
      expect(body.status).toBe("degraded");
      expect(body.line).toEqual({ status: "degraded" });
      expect(calls).toEqual([]);
    });

    it("token 無效（LINE 回 401）：degraded、HTTP 200", async () => {
      const { health } = setup({ botInfo: [unauthorized] });
      const { httpStatus, body } = await health.check();
      expect(httpStatus).toBe(200);
      expect(body.status).toBe("degraded");
      expect(body.line).toEqual({ status: "degraded" });
    });

    it.each([
      ["LINE 回 500", () => new Response("internal error", { status: 500 })],
      ["連不上 LINE", () => Promise.reject(new TypeError("fetch failed"))],
    ])("LINE API 呼叫失敗（%s）：degraded、HTTP 200", async (_, failure) => {
      const { health } = setup({ botInfo: [failure] });
      const { httpStatus, body } = await health.check();
      expect(httpStatus).toBe(200);
      expect(body.status).toBe("degraded");
      expect(body.line).toEqual({ status: "degraded" });
    });

    it("LINE 沒有回應：等到逾時（預設 2 秒）就算 degraded，不會一直等", async () => {
      const { health } = setup({
        fetch: (_url, init) =>
          new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason))),
      });
      const started = Date.now();
      const { httpStatus, body } = await health.check();
      expect(Date.now() - started).toBeGreaterThanOrEqual(1_900);
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(httpStatus).toBe(200);
      expect(body.line).toEqual({ status: "degraded" });
    });

    it("LINE 的檢查結果快取 5 分鐘：5 分鐘內不再呼叫，超過才重新呼叫", async () => {
      const { health, calls, advance } = setup();

      await health.check();
      advance(FIVE_MINUTES - 1);
      expect((await health.check()).body.line).toEqual({ status: "ok" });
      expect(calls).toHaveLength(1);

      advance(1);
      await health.check();
      expect(calls).toHaveLength(2);
    });

    it("失敗的結果也快取 5 分鐘，之後 LINE 恢復就回到 ok", async () => {
      const { health, calls, advance } = setup({ botInfo: [unauthorized] });

      expect((await health.check()).body.status).toBe("degraded");
      advance(FIVE_MINUTES - 1);
      expect((await health.check()).body.status).toBe("degraded");
      expect(calls).toHaveLength(1);

      advance(1);
      expect((await health.check()).body.status).toBe("ok");
      expect(calls).toHaveLength(2);
    });

    it("同時進來的多個請求只呼叫一次 LINE API", async () => {
      const { health, calls } = setup();
      await Promise.all([health.check(), health.check(), health.check()]);
      expect(calls).toHaveLength(1);
    });

    it("開發模式：不呼叫 LINE API，LINE 沒有設定也回 ok", async () => {
      const { health, calls } = setup({ env: { DEV_MODE: "true", NODE_ENV: "development" } });
      const { httpStatus, body } = await health.check();
      expect(httpStatus).toBe(200);
      expect(body.status).toBe("ok");
      expect(body.line).toEqual({ status: "ok" });
      expect(calls).toEqual([]);
    });
  });

  it("回應不含 secret、token、連線字串或 LINE 的錯誤細節，只有規格列出的欄位", async () => {
    const { health } = setup({
      botInfo: [() => Response.json({ message: `invalid token ${ACCESS_TOKEN}` }, { status: 401 })],
    });

    const { body } = await health.check();
    const json = JSON.stringify(body);

    for (const secret of [ACCESS_TOKEN, CHANNEL_SECRET, DATABASE_URL, "db-password", "invalid token", "Ubot", "@bot"]) {
      expect(json).not.toContain(secret);
    }
    expect(Object.keys(body).sort()).toEqual(["app", "line", "status", "timestamp", "uptimeSeconds", "version"]);
    expect(Object.keys(body.app)).toEqual(["status"]);
    expect(Object.keys(body.line)).toEqual(["status"]);
  });
});
