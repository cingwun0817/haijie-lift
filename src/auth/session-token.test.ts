import { describe, expect, it } from "vitest";
import { SESSION_MAX_AGE_SECONDS, decodeSession, encodeSession, type PlatformSession } from "./session-token";

const secret = "test-secret-0123456789-0123456789-abcdef";
const now = new Date("2026-12-14T10:00:00+08:00");
const in7Days = now.getTime() + SESSION_MAX_AGE_SECONDS * 1000;

describe("平台登入 session", () => {
  it("登入有效 7 天", () => {
    expect(SESSION_MAX_AGE_SECONDS).toBe(7 * 24 * 60 * 60);
  });

  it("系統管理員和 LINE 登入的 session 都能原樣讀回", () => {
    const sessions: PlatformSession[] = [
      { kind: "system_admin", adminId: 1, username: "admin", expiresAt: in7Days },
      { kind: "line", userId: 7, expiresAt: in7Days },
    ];
    for (const s of sessions) expect(decodeSession(encodeSession(s, secret), secret, now)).toEqual(s);
  });

  it("過期後無效", () => {
    const token = encodeSession({ kind: "line", userId: 7, expiresAt: in7Days }, secret);

    expect(decodeSession(token, secret, new Date(in7Days - 1))).not.toBeNull();
    expect(decodeSession(token, secret, new Date(in7Days))).toBeNull();
  });

  it("簽章不符或內容被竄改時無效", () => {
    const token = encodeSession({ kind: "line", userId: 7, expiresAt: in7Days }, secret);
    const [, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ kind: "line", userId: 1, expiresAt: in7Days })).toString("base64url");

    expect(decodeSession(token, "another-secret-0123456789-0123456789", now)).toBeNull();
    expect(decodeSession(`${forged}.${signature}`, secret, now)).toBeNull();
    expect(decodeSession(undefined, secret, now)).toBeNull();
    expect(decodeSession("garbage", secret, now)).toBeNull();
  });

  it("舊格式（只有 adminId，沒有 kind）的 session 無效，要重新登入", () => {
    const old = encodeSession({ adminId: 1, username: "admin", expiresAt: in7Days } as unknown as PlatformSession, secret);

    expect(decodeSession(old, secret, now)).toBeNull();
  });
});
