// 真正的 LINE Messaging API 客戶端：回覆（reply）和推播（push）。
// https://developers.line.biz/en/reference/messaging-api/#send-reply-message
// https://developers.line.biz/en/reference/messaging-api/#send-push-message
//
// 失敗（4xx/5xx、逾時、連線失敗）時丟出 LineApiError，由 LINE 轉接層記錄下來；
// 轉接層照樣回應 webhook 200，LINE 才不會一直重送同一個事件。

import type { LineClient, LineMessage } from "./client";

/** Messaging API 的網域（上傳圖文選單圖片另外用 api-data.line.me） */
export const LINE_API_BASE = "https://api.line.me";
/** LINE 處理 webhook 的時限很短，回覆和推播都不要等太久 */
const DEFAULT_TIMEOUT_MS = 10_000;

export type LineFetch = (input: string, init: RequestInit) => Promise<Response>;

/** 呼叫 LINE API 需要的連線設定 */
export type LineApiConnection = {
  /** Messaging API channel 的 Channel access token（長期） */
  accessToken: string;
  /** 測試時換成假的 fetch */
  fetch?: LineFetch;
  /** 等 LINE 回應的時限（毫秒） */
  timeoutMs?: number;
};

export type MessagingApiClientOptions = LineApiConnection;

/** 呼叫 LINE API 失敗。訊息裡有 API、狀態碼、LINE 的錯誤說明和 request ID，不含 access token。 */
export class LineApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly requestId: string | null,
  ) {
    super(message);
    this.name = "LineApiError";
  }
}

/** LINE 的錯誤回應：{ message, details: [{ message, property }] } */
async function errorDetail(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { message?: unknown; details?: { message?: unknown; property?: unknown }[] };
    const details = Array.isArray(body.details)
      ? body.details.map((d) => (d.property ? `${String(d.property)}: ${String(d.message)}` : String(d.message)))
      : [];
    return [String(body.message ?? ""), ...details].filter(Boolean).join("; ");
  } catch {
    return text.slice(0, 500);
  }
}

/**
 * 送出一個 LINE API 請求，失敗時丟出 LineApiError。回傳成功的回應，由呼叫端決定要不要讀 body。
 * name 是寫在錯誤訊息裡的 API 名稱（例如 push）。
 */
export async function callLineApi(
  name: string,
  url: string,
  init: RequestInit,
  { accessToken, fetch = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS }: LineApiConnection,
): Promise<Response> {
  const headers = new Headers(init.headers);
  try {
    headers.set("Authorization", `Bearer ${accessToken}`);
  } catch {
    // Node 的錯誤訊息會帶出整個標頭值（也就是 token），不要往外傳
    throw new LineApiError(`LINE API ${name} 失敗：access token 格式不正確（例如多了換行或空白），請重新複製`, null, null);
  }
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const timedOut = err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError");
    const reason = timedOut ? `逾時（${timeoutMs} ms 內沒有回應）` : err instanceof Error ? err.message : String(err);
    throw new LineApiError(`LINE API ${name} 失敗：${reason}`, null, null);
  }
  if (!response.ok) {
    const requestId = response.headers.get("x-line-request-id");
    const detail = await errorDetail(response);
    throw new LineApiError(
      `LINE API ${name} 失敗：HTTP ${response.status}${detail ? ` ${detail}` : ""}${requestId ? `（request ID ${requestId}）` : ""}`,
      response.status,
      requestId,
    );
  }
  return response;
}

export function createMessagingApiClient(options: MessagingApiClientOptions): LineClient {
  async function post(name: string, path: string, body: unknown): Promise<void> {
    const response = await callLineApi(
      name,
      `${LINE_API_BASE}${path}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      options,
    );
    // 成功時 LINE 回 {}（或 sentMessages）；讀完讓連線可以重複使用
    await response.body?.cancel();
  }

  return {
    async reply(replyToken: string, messages: LineMessage[]) {
      await post("reply", "/v2/bot/message/reply", { replyToken, messages });
    },
    async push(lineUserId: string, messages: LineMessage[]) {
      await post("push", "/v2/bot/message/push", { to: lineUserId, messages });
    },
  };
}
