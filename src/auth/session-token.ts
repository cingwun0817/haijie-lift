import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * 平台的登入 session，以 HMAC 簽章後放在 cookie。
 * 只記「是誰」，不記角色和狀態：每次請求都重新從資料庫讀（見 src/auth/platform.ts）。
 *
 * - system_admin：系統管理員（env 帳號密碼登入，不綁 LINE）
 * - line：用 LINE Login 登入的使用者
 */
export type PlatformSession =
  | { kind: "system_admin"; adminId: number; username: string; expiresAt: number }
  | { kind: "line"; userId: number; expiresAt: number };

export const SESSION_COOKIE = "haijie_session";
/** 平台登入有效 7 天 */
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET 必須設定，且至少 32 個字元");
  }
  return secret;
}

export function encodeSession(session: PlatformSession, secret: string): string {
  const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

function isSession(v: unknown): v is PlatformSession {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  if (typeof s.expiresAt !== "number") return false;
  if (s.kind === "system_admin") return typeof s.adminId === "number" && typeof s.username === "string";
  if (s.kind === "line") return typeof s.userId === "number";
  return false;
}

/** 簽章正確、格式正確且未過期時回傳 session，否則回傳 null。 */
export function decodeSession(token: string | undefined, secret: string, now: Date): PlatformSession | null {
  if (!token) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload, secret));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const session: unknown = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (!isSession(session)) return null;
    return session.expiresAt > now.getTime() ? session : null;
  } catch {
    return null;
  }
}
