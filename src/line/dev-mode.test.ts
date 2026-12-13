import { describe, expect, it } from "vitest";
import { assertDevModeAllowed, devModeEnabled } from "./dev-mode";

describe("開發模式", () => {
  it("只有設定 DEV_MODE=true 且不是正式環境時才開啟", () => {
    expect(devModeEnabled({ DEV_MODE: "true", NODE_ENV: "development" })).toBe(true);
    expect(devModeEnabled({ DEV_MODE: "true", NODE_ENV: "test" })).toBe(true);
    expect(devModeEnabled({ NODE_ENV: "development" })).toBe(false);
    expect(devModeEnabled({ DEV_MODE: "1", NODE_ENV: "development" })).toBe(false);
    expect(devModeEnabled({ DEV_MODE: "false", NODE_ENV: "development" })).toBe(false);
  });

  it("正式環境一定關閉；設定了 DEV_MODE 時拒絕啟動", () => {
    expect(devModeEnabled({ DEV_MODE: "true", NODE_ENV: "production" })).toBe(false);
    expect(() => assertDevModeAllowed({ DEV_MODE: "true", NODE_ENV: "production" })).toThrow(/正式環境/);
    expect(() => assertDevModeAllowed({ NODE_ENV: "production" })).not.toThrow();
    expect(() => assertDevModeAllowed({ DEV_MODE: "true", NODE_ENV: "development" })).not.toThrow();
  });
});
