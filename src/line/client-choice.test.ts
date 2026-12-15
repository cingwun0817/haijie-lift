import { describe, expect, it } from "vitest";
import { chooseLineClient } from "./client-choice";

describe("選用哪一個 LINE 客戶端", () => {
  it("非開發模式且設定了 access token 時，用真正的 Messaging API 客戶端", () => {
    expect(chooseLineClient({ NODE_ENV: "production", LINE_CHANNEL_ACCESS_TOKEN: "token" })).toEqual({
      kind: "messaging-api",
      accessToken: "token",
    });
    expect(chooseLineClient({ NODE_ENV: "development", DEV_MODE: "false", LINE_CHANNEL_ACCESS_TOKEN: " token " })).toEqual({
      kind: "messaging-api",
      accessToken: "token",
    });
  });

  it("開發模式一律用記錄用的假客戶端，即使設定了 access token", () => {
    expect(chooseLineClient({ NODE_ENV: "development", DEV_MODE: "true", LINE_CHANNEL_ACCESS_TOKEN: "token" })).toEqual({
      kind: "recording",
    });
    expect(chooseLineClient({ NODE_ENV: "development", DEV_MODE: "true" })).toEqual({ kind: "recording" });
  });

  it("非開發模式又沒有設定 access token（或只有空白）時，是尚未設定", () => {
    expect(chooseLineClient({ NODE_ENV: "production" })).toEqual({ kind: "unconfigured" });
    expect(chooseLineClient({ NODE_ENV: "production", LINE_CHANNEL_ACCESS_TOKEN: "  " })).toEqual({ kind: "unconfigured" });
  });
});
