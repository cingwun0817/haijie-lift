import { describe, expect, it } from "vitest";
import type { LineMessage } from "./client";
import { createMessagingApiClient } from "./messaging-api";

const TOKEN = "test-access-token";
const messages: LineMessage[] = [{ type: "text", text: "你好" }];

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

/** 假的 fetch：記錄每個請求，依序回傳給定的回應 */
function fakeFetch(...responses: (Response | (() => Promise<Response>))[]) {
  const calls: Call[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
    });
    const next = responses.shift() ?? new Response("{}", { status: 200 });
    return typeof next === "function" ? next() : next;
  };
  return { fetch, calls };
}

describe("Messaging API 客戶端", () => {
  it("回覆：以 access token 呼叫 reply API，送出 reply token 和訊息", async () => {
    const { fetch, calls } = fakeFetch();
    const client = createMessagingApiClient({ accessToken: TOKEN, fetch });

    await client.reply("reply-token-1", messages);

    expect(calls).toEqual([
      {
        url: "https://api.line.me/v2/bot/message/reply",
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: { replyToken: "reply-token-1", messages },
      },
    ]);
  });

  it("推播：以 access token 呼叫 push API，收件人是 LINE user ID", async () => {
    const { fetch, calls } = fakeFetch();
    const client = createMessagingApiClient({ accessToken: TOKEN, fetch });

    await client.push("U123", messages);

    expect(calls).toEqual([
      expect.objectContaining({ url: "https://api.line.me/v2/bot/message/push", method: "POST", body: { to: "U123", messages } }),
    ]);
  });

  it.each([
    [400, "The request body has 1 error(s)"],
    [401, "Authentication failed"],
    [500, "Internal server error"],
  ])("LINE 回應 %i 時丟出錯誤，帶上狀態碼和 LINE 的錯誤說明，不含 access token", async (status, message) => {
    const { fetch } = fakeFetch(
      new Response(JSON.stringify({ message }), { status, headers: { "x-line-request-id": "req-1" } }),
    );
    const client = createMessagingApiClient({ accessToken: TOKEN, fetch });

    const error = await client.reply("reply-token-1", messages).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain(String(status));
    expect(String(error)).toContain(message);
    expect(String(error)).toContain("req-1");
    expect(String(error)).not.toContain(TOKEN);
  });

  it("LINE 沒有在時限內回應時，中止請求並丟出逾時錯誤", async () => {
    const fetch = (_: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const client = createMessagingApiClient({ accessToken: TOKEN, fetch, timeoutMs: 20 });

    await expect(client.push("U123", messages)).rejects.toThrow(/逾時/);
  });

  it("連線失敗時丟出錯誤，說明是哪一個 API", async () => {
    const fetch = async () => {
      throw new TypeError("fetch failed");
    };
    const client = createMessagingApiClient({ accessToken: TOKEN, fetch });

    await expect(client.push("U123", messages)).rejects.toThrow(/push.*fetch failed/);
  });

  it("access token 格式不對（例如貼上時多了換行）時丟出錯誤，錯誤訊息不含 token，也不送出請求", async () => {
    const { fetch, calls } = fakeFetch();
    const client = createMessagingApiClient({ accessToken: `${TOKEN}\nsecond-line`, fetch });

    const error = await client.push("U123", messages).catch((e: unknown) => e);

    expect(String(error)).toMatch(/push.*access token/);
    expect(String(error)).not.toContain(TOKEN);
    expect(calls).toEqual([]);
  });
});
