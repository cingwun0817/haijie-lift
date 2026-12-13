import { createHmac, timingSafeEqual } from "node:crypto";

/** 管理者 session 的內容，以 HMAC 簽章後放在 cookie。 */
export type AdminSession = { adminId: number; username: string; expiresAt: number };

export const SESSION_COOKIE = "haijie_admin_session";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 12;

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

export function encodeSession(session: AdminSession, secret: string): string {
  const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

/** 簽章正確且未過期時回傳 session，否則回傳 null。 */
export function decodeSession(token: string | undefined, secret: string, now: Date): AdminSession | null {
  if (!token) return null;
  const [payload, signature] = token.split(".");
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload, secret));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString()) as AdminSession;
    if (typeof session.adminId !== "number" || typeof session.expiresAt !== "number") return null;
    return session.expiresAt > now.getTime() ? session : null;
  } catch {
    return null;
  }
}
