// LINE Login（OAuth 2.0 / OpenID Connect）。只用來取得登入者的 LINE user ID，
// 再對上聊天室裡的使用者。LINE Login channel 必須和 Messaging API channel 在同一個 provider 底下，
// 才會拿到同一個 LINE user ID（見 ADR-0001）。設定一律來自環境變數。

import { randomBytes } from "node:crypto";
import { appBaseUrl } from "@/lib/app-url";

export const LINE_AUTHORIZE_URL = "https://access.line.me/oauth2/v2.1/authorize";
export const LINE_TOKEN_URL = "https://api.line.me/oauth2/v2.1/token";
export const LINE_VERIFY_URL = "https://api.line.me/oauth2/v2.1/verify";

/** callback 的路徑；完整網址是 APP_BASE_URL 加上這個路徑，要和 LINE Developers 後台設定的一致 */
export const LINE_CALLBACK_PATH = "/api/auth/line/callback";

export type LineLoginConfig = {
  channelId: string;
  channelSecret: string;
  callbackUrl: string;
};

type Env = Record<string, string | undefined>;

/** 三個環境變數都設定了才回傳設定；沒有設定時平台的 LINE 登入按鈕會停用 */
export function lineLoginConfig(env: Env = process.env): LineLoginConfig | null {
  const channelId = env.LINE_LOGIN_CHANNEL_ID?.trim();
  const channelSecret = env.LINE_LOGIN_CHANNEL_SECRET?.trim();
  const baseUrl = appBaseUrl(env);
  if (!channelId || !channelSecret || !baseUrl) return null;
  return { channelId, channelSecret, callbackUrl: `${baseUrl}${LINE_CALLBACK_PATH}` };
}

/** 防 CSRF 的 state 和防重送的 nonce，放在短效的 cookie 裡，callback 時比對 */
export type LoginAttempt = { state: string; nonce: string };

export function newLoginAttempt(): LoginAttempt {
  return { state: randomBytes(24).toString("base64url"), nonce: randomBytes(24).toString("base64url") };
}

export function authorizeUrl(config: LineLoginConfig, attempt: LoginAttempt): string {
  const url = new URL(LINE_AUTHORIZE_URL);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.channelId,
    redirect_uri: config.callbackUrl,
    state: attempt.state,
    nonce: attempt.nonce,
    scope: "openid profile",
  }).toString();
  return url.toString();
}

export class LineLoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LineLoginError";
  }
}

type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

/**
 * 用 callback 帶回來的 code 換 ID token，再請 LINE 驗證 ID token（簽章、audience、期限、nonce），
 * 回傳登入者的 LINE user ID（ID token 的 sub）。任何一步失敗都丟出 LineLoginError。
 */
export async function exchangeCodeForLineUserId(
  config: LineLoginConfig,
  code: string,
  nonce: string,
  fetchFn: FetchFn = fetch,
): Promise<string> {
  const form = (fields: Record<string, string>) => ({
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });

  const tokenRes = await fetchFn(
    LINE_TOKEN_URL,
    form({
      grant_type: "authorization_code",
      code,
      redirect_uri: config.callbackUrl,
      client_id: config.channelId,
      client_secret: config.channelSecret,
    }),
  );
  if (!tokenRes.ok) throw new LineLoginError(`LINE token endpoint 回應 ${tokenRes.status}`);
  const token = (await tokenRes.json()) as { id_token?: unknown };
  if (typeof token.id_token !== "string") throw new LineLoginError("LINE 沒有回傳 ID token");

  const verifyRes = await fetchFn(
    LINE_VERIFY_URL,
    form({ id_token: token.id_token, client_id: config.channelId, nonce }),
  );
  if (!verifyRes.ok) throw new LineLoginError(`LINE ID token 驗證失敗（${verifyRes.status}）`);
  const claims = (await verifyRes.json()) as { sub?: unknown; aud?: unknown; nonce?: unknown };
  if (claims.aud !== config.channelId) throw new LineLoginError("ID token 的 audience 不符");
  if (claims.nonce !== nonce) throw new LineLoginError("ID token 的 nonce 不符");
  if (typeof claims.sub !== "string" || !claims.sub) throw new LineLoginError("ID token 沒有 LINE user ID");
  return claims.sub;
}
