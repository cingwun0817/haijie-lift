import type { Pool } from "mysql2/promise";

/** 資料庫檢查查詢的時限：連線卡住時，健康檢查不能跟著卡住 */
const DEFAULT_TIMEOUT_MS = 2_000;

/** 在 ms 內沒有結果就丟出錯誤 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`資料庫查詢逾時（${ms} ms 內沒有回應）`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 執行一次 SELECT 1；連不上、查詢失敗或逾時時丟出錯誤。 */
export async function pingDatabase(pool: Pool, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}): Promise<void> {
  const query = pool.query({ sql: "SELECT 1", timeout: timeoutMs });
  // 逾時後查詢仍可能失敗，不要變成未處理的 rejection
  query.catch(() => {});
  await withTimeout(query, timeoutMs);
}

