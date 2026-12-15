import type { Store } from "./store";

/** 交易遇到死結或鎖等待逾時時，最多再重試幾次 */
export const TRANSACTION_RETRIES = 2;

/** 重試前等待的毫秒數：固定的最短時間加上隨次數變長的隨機時間，讓對方的交易先完成、雙方不會同時再撞一次 */
const RETRY_DELAY_MIN_MS = 5;
const RETRY_DELAY_JITTER_MS = 20;

/** MariaDB 的死結（1213）和鎖等待逾時（1205） */
const LOCK_CONFLICT_ERRNOS = new Set([1213, 1205]);

/** 交易因為和別的交易搶鎖而失敗：整個交易撤回後重新執行就可能成功 */
export function isLockConflict(err: unknown): boolean {
  return typeof err === "object" && err !== null && LOCK_CONFLICT_ERRNOS.has((err as { errno?: number }).errno ?? -1);
}

/**
 * 包住儲存：交易遇到死結或鎖等待逾時時，整個交易撤回後重新執行，最多重試 retries 次；仍然失敗才丟出錯誤。
 * 交易內的寫入（包括操作紀錄）隨撤回一起消失，所以不會重複；推播在交易成功後才由規則模組產生。
 * 交易內呼叫的巢狀交易沿用外層交易，不另外重試。
 */
export function withTransactionRetry(store: Store, retries = TRANSACTION_RETRIES): Store {
  return {
    ...store,
    async transaction(fn) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await store.transaction(fn);
        } catch (err) {
          if (attempt >= retries || !isLockConflict(err)) throw err;
          const delay = RETRY_DELAY_MIN_MS + Math.random() * RETRY_DELAY_JITTER_MS * (attempt + 1);
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
    },
  };
}
