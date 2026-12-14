import { describe, expect, it } from "vitest";
import { appBaseUrl, platformUrl } from "./app-url";

describe("平台網址", () => {
  it("由 APP_BASE_URL 組出平台首頁網址，結尾的斜線只留一個", () => {
    expect(platformUrl({ APP_BASE_URL: "https://lift.example.com" })).toBe("https://lift.example.com/");
    expect(platformUrl({ APP_BASE_URL: " https://lift.example.com/// " })).toBe("https://lift.example.com/");
    expect(appBaseUrl({ APP_BASE_URL: "https://lift.example.com/" })).toBe("https://lift.example.com");
  });

  it("沒有設定或不是 http(s) 網址時回傳 null", () => {
    expect(platformUrl({})).toBeNull();
    expect(platformUrl({ APP_BASE_URL: "  " })).toBeNull();
    expect(platformUrl({ APP_BASE_URL: "lift.example.com" })).toBeNull();
    expect(platformUrl({ APP_BASE_URL: "javascript:alert(1)" })).toBeNull();
  });
});
