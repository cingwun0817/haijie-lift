// 健康檢查（GET /api/health）：給監控服務、部署後的 health check 和人工查看系統狀態。
// 回應全部公開，所以只回整體狀態，不回任何資料庫或 LINE 的細節、secret、token 或錯誤訊息；
// 失敗的原因只記在伺服器的 log。

import { taipeiIsoString } from "@/lib/taipei-time";
import { devModeEnabled } from "@/line/dev-mode";
import { callLineApi, LINE_API_BASE, type LineFetch } from "@/line/messaging-api";

/** LINE 檢查結果的快取時間：避免每次健康檢查都打 LINE */
const LINE_CACHE_MS = 5 * 60 * 1000;
/** 等 LINE 回應的時限；健康檢查不能等太久 */
const LINE_TIMEOUT_MS = 5_000;

/** 環境變數（通常就是 process.env）；只讀 DEV_MODE、NODE_ENV、LINE_CHANNEL_SECRET、LINE_CHANNEL_ACCESS_TOKEN */
type Env = Partial<Record<string, string>>;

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
  lineTimeoutMs?: number;
};

export function createHealthCheck({ env, version, now, uptimeSeconds, pingDatabase, fetch, lineTimeoutMs = LINE_TIMEOUT_MS }: HealthCheckDeps) {
  let lineCache: { expiresAt: number; result: Promise<boolean> } | null = null;

  /** 用 bot info 驗證 access token；成功是 true。結果（包含失敗）快取 5 分鐘，同時進來的請求共用同一次呼叫。 */
  function lineReachable(accessToken: string): Promise<boolean> {
    const at = now().getTime();
    if (lineCache && at < lineCache.expiresAt) return lineCache.result;
    const result = callLineApi("bot info", `${LINE_API_BASE}/v2/bot/info`, { method: "GET" }, { accessToken, fetch, timeoutMs: lineTimeoutMs })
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
    // 開發模式的回覆和推播都送到模擬器，不需要 LINE
    if (devModeEnabled(env)) return "ok";
    const accessToken = env.LINE_CHANNEL_ACCESS_TOKEN?.trim();
    if (!env.LINE_CHANNEL_SECRET?.trim() || !accessToken) return "degraded";
    return (await lineReachable(accessToken)) ? "ok" : "degraded";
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
