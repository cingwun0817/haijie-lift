// 健康檢查（GET /api/health）：給監控服務、部署後的 health check 和人工查看系統狀態。
// 回應全部公開，所以只回整體狀態，不回任何資料庫或 LINE 的細節、secret、token 或錯誤訊息；
// 失敗的原因只記在伺服器的 log。

import { taipeiIsoString } from "@/lib/taipei-time";
import { chooseLineClient } from "@/line/client-choice";
import { callLineApi, LINE_API_BASE, type LineFetch } from "@/line/messaging-api";

/** LINE 檢查結果的快取時間：避免每次健康檢查都打 LINE */
const LINE_CACHE_MS = 5 * 60 * 1000;
/** 等 LINE 回應的時限：和資料庫一樣 2 秒，LINE 卡住時健康檢查本身才不會被監控判定逾時 */
const LINE_TIMEOUT_MS = 2_000;

type Env = Partial<Record<"DEV_MODE" | "NODE_ENV" | "LINE_CHANNEL_SECRET" | "LINE_CHANNEL_ACCESS_TOKEN", string>>;

export type HealthStatus = "ok" | "degraded" | "down";

export type HealthReport = {
  /** 資料庫連不上 → down；LINE 有問題 → degraded；其餘 ok */
  status: HealthStatus;
  /** 伺服器現在時間，台灣時區 ISO 8601 */
  timestamp: string;
  /** 部署的 git commit（短 SHA）；取不到時是 null */
  version: string | null;
  uptimeSeconds: number;
  app: { status: "ok" };
  line: { status: "ok" | "degraded" };
};

export type HealthCheckDeps = {
  env: Env;
  version: string | null;
  now: () => Date;
  /** 伺服器程序已經跑了多久（秒） */
  uptimeSeconds: () => number;
  /** 對資料庫執行一次輕量查詢；連不上、失敗或逾時時丟出錯誤 */
  pingDatabase: () => Promise<void>;
  /** 測試時換成假的 fetch */
  fetch?: LineFetch;
};

export function createHealthCheck({ env, version, now, uptimeSeconds, pingDatabase, fetch }: HealthCheckDeps) {
  let lineCache: { expiresAt: number; result: Promise<boolean> } | null = null;

  /** 用 bot info 驗證 access token；成功是 true。結果（包含失敗）快取 5 分鐘，同時進來的請求共用同一次呼叫。 */
  function lineReachable(accessToken: string): Promise<boolean> {
    const at = now().getTime();
    if (lineCache && at < lineCache.expiresAt) return lineCache.result;
    const result = callLineApi("bot info", `${LINE_API_BASE}/v2/bot/info`, { method: "GET" }, { accessToken, fetch, timeoutMs: LINE_TIMEOUT_MS })
      .then(async (response) => {
        // 不需要內容；讀完讓連線可以重複使用
        await response.body?.cancel();
        return true;
      })
      .catch((err: unknown) => {
        // LineApiError 的訊息不含 access token
        console.error("[health] LINE 檢查失敗", err instanceof Error ? err.message : err);
        return false;
      });
    lineCache = { expiresAt: at + LINE_CACHE_MS, result };
    return result;
  }

  async function lineStatus(): Promise<"ok" | "degraded"> {
    // 和實際送訊息時用同一個判斷（client-choice.ts）
    const choice = chooseLineClient(env);
    switch (choice.kind) {
      case "recording":
        // 開發模式的回覆和推播都送到模擬器，不需要 LINE
        return "ok";
      case "unconfigured":
        return "degraded";
      case "messaging-api":
        // 沒有 Channel secret 時 webhook 一律回 503
        if (!env.LINE_CHANNEL_SECRET?.trim()) return "degraded";
        return (await lineReachable(choice.accessToken)) ? "ok" : "degraded";
    }
  }

  async function databaseUp(): Promise<boolean> {
    try {
      await pingDatabase();
      return true;
    } catch (err) {
      console.error("[health] 資料庫檢查失敗", err instanceof Error ? err.message : err);
      return false;
    }
  }

  return {
    async check(): Promise<{ httpStatus: 200 | 503; body: HealthReport }> {
      const timestamp = taipeiIsoString(now());
      const [dbUp, line] = await Promise.all([databaseUp(), lineStatus()]);
      const status: HealthStatus = !dbUp ? "down" : line !== "ok" ? "degraded" : "ok";
      return {
        httpStatus: status === "down" ? 503 : 200,
        body: {
          status,
          timestamp,
          version,
          uptimeSeconds: Math.floor(uptimeSeconds()),
          app: { status: "ok" },
          line: { status: line },
        },
      };
    },
  };
}

export type HealthCheck = ReturnType<typeof createHealthCheck>;

/** 健康檢查的 HTTP 回應：監控服務和中間的快取都不能沿用舊的結果 */
export async function healthResponse(health: HealthCheck): Promise<Response> {
  const { httpStatus, body } = await health.check();
  return Response.json(body, { status: httpStatus, headers: { "Cache-Control": "no-store" } });
}
