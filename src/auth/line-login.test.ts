import { describe, expect, it } from "vitest";
import {
  LINE_TOKEN_URL,
  LINE_VERIFY_URL,
  LineLoginError,
  authorizeUrl,
  exchangeCodeForLineUserId,
  lineLoginConfig,
  newLoginAttempt,
} from "./line-login";

const env = {
  LINE_LOGIN_CHANNEL_ID: "1650000000",
  LINE_LOGIN_CHANNEL_SECRET: "login-secret",
  APP_BASE_URL: "https://lift.example.com/",
};
const config = lineLoginConfig(env)!;

type Call = { url: string; body: URLSearchParams };

function fakeFetch(responses: Record<string, { status?: number; json: unknown }>) {
  const calls: Call[] = [];
  const fetchFn = async (url: string, init: RequestInit) => {
    calls.push({ url, body: new URLSearchParams(String(init.body)) });
    const r = responses[url];
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200 });
  };
  return { fetchFn, calls };
}

describe("LINE Login 設定", () => {
  it("channel ID、secret 和平台網址都來自環境變數；callback 網址由平台網址組成", () => {
    expect(config).toEqual({
      channelId: "1650000000",
      channelSecret: "login-secret",
      callbackUrl: "https://lift.example.com/api/auth/line/callback",
    });
  });

  it("缺任何一個環境變數時視為沒有設定", () => {
    expect(lineLoginConfig({})).toBeNull();
    expect(lineLoginConfig({ ...env, LINE_LOGIN_CHANNEL_SECRET: " " })).toBeNull();
    expect(lineLoginConfig({ ...env, APP_BASE_URL: undefined })).toBeNull();
  });
});

describe("LINE 授權頁網址", () => {
  it("帶上 channel ID、callback、state、nonce，只要 openid 和 profile", () => {
    const url = new URL(authorizeUrl(config, { state: "s1", nonce: "n1" }));

    expect(url.origin + url.pathname).toBe("https://access.line.me/oauth2/v2.1/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "1650000000",
      redirect_uri: "https://lift.example.com/api/auth/line/callback",
      state: "s1",
      nonce: "n1",
      scope: "openid profile",
    });
  });

  it("每次登入的 state 和 nonce 都不同", () => {
    const a = newLoginAttempt();
    const b = newLoginAttempt();
    expect(a.state).not.toBe(b.state);
    expect(a.nonce).not.toBe(b.nonce);
  });
});

describe("用 code 換 LINE user ID", () => {
  it("換到 ID token 後交給 LINE 驗證，回傳 sub（LINE user ID）", async () => {
    const { fetchFn, calls } = fakeFetch({
      [LINE_TOKEN_URL]: { json: { id_token: "id.token.value" } },
      [LINE_VERIFY_URL]: { json: { sub: "U1234", aud: "1650000000", nonce: "n1" } },
    });

    expect(await exchangeCodeForLineUserId(config, "code-1", "n1", fetchFn)).toBe("U1234");
    expect(Object.fromEntries(calls[0].body)).toEqual({
      grant_type: "authorization_code",
      code: "code-1",
      redirect_uri: "https://lift.example.com/api/auth/line/callback",
      client_id: "1650000000",
      client_secret: "login-secret",
    });
    expect(Object.fromEntries(calls[1].body)).toEqual({ id_token: "id.token.value", client_id: "1650000000", nonce: "n1" });
  });

  it("token 或驗證失敗、audience 或 nonce 不符時，丟出 LineLoginError", async () => {
    const cases = [
      { token: { status: 400, json: { error: "invalid_grant" } }, verify: { json: {} } },
      { token: { json: {} }, verify: { json: {} } },
      { token: { json: { id_token: "t" } }, verify: { status: 400, json: { error: "invalid_request" } } },
      { token: { json: { id_token: "t" } }, verify: { json: { sub: "U1", aud: "other-channel", nonce: "n1" } } },
      { token: { json: { id_token: "t" } }, verify: { json: { sub: "U1", aud: "1650000000", nonce: "other" } } },
      { token: { json: { id_token: "t" } }, verify: { json: { aud: "1650000000", nonce: "n1" } } },
    ];
    for (const c of cases) {
      const { fetchFn } = fakeFetch({ [LINE_TOKEN_URL]: c.token, [LINE_VERIFY_URL]: c.verify });
      await expect(exchangeCodeForLineUserId(config, "code", "n1", fetchFn)).rejects.toBeInstanceOf(LineLoginError);
    }
  });
});
