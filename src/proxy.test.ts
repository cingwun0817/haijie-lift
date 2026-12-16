import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import { config } from "./proxy";

// proxy 只看 matcher 列出的路徑；沒被比對到的路徑不檢查登入，也就不會被導到 /login。
describe("登入保護（src/proxy.ts）的範圍", () => {
  it("健康檢查 /heartbeat 不需要登入：不經過登入檢查", () => {
    expect(unstable_doesMiddlewareMatch({ config, url: "/heartbeat" })).toBe(false);
  });

  it("首頁和後台頁面要登入：會經過登入檢查", () => {
    expect(unstable_doesMiddlewareMatch({ config, url: "/" })).toBe(true);
    expect(unstable_doesMiddlewareMatch({ config, url: "/admin" })).toBe(true);
    expect(unstable_doesMiddlewareMatch({ config, url: "/admin/users" })).toBe(true);
  });
});
