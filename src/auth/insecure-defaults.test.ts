import { describe, expect, it, vi } from "vitest";
import { createMemoryStore } from "@/reservation/memory-store";
import { ensureAdmin } from "./admin";
import { assertNoPublicDefaults, DEV_ADMIN_PASSWORD, DEV_SESSION_SECRET, publicDefaultProblems } from "./insecure-defaults";

const STRONG_SECRET = "a-strong-random-session-secret-0123456789abcdef";
const live = { DEV_MODE: "false", NODE_ENV: "development", SESSION_SECRET: STRONG_SECRET, ADMIN_USERNAME: "admin" };

async function storeWithAdmin(password: string, username = "admin") {
  const store = createMemoryStore();
  await ensureAdmin(store, username, password);
  return store;
}

describe("關閉開發模式時，不能沿用 repo 裡公開的預設值", () => {
  it("預設值和 docker-compose.yml 裡寫的一樣", async () => {
    const { readFileSync } = await import("node:fs");
    const compose = readFileSync("docker-compose.yml", "utf8");
    expect(compose).toContain(`\${ADMIN_PASSWORD:-${DEV_ADMIN_PASSWORD}}`);
    expect(compose).toContain(`\${SESSION_SECRET:-${DEV_SESSION_SECRET}}`);
  });

  it("SESSION_SECRET 和系統管理員密碼都換過時，沒有問題", async () => {
    const store = await storeWithAdmin("a-strong-admin-password");

    expect(await publicDefaultProblems(store, live)).toEqual([]);
  });

  it("SESSION_SECRET 是預設值時，說明要產生新的", async () => {
    const store = await storeWithAdmin("a-strong-admin-password");

    const problems = await publicDefaultProblems(store, { ...live, SESSION_SECRET: DEV_SESSION_SECRET });

    expect(problems).toEqual([expect.stringContaining("openssl rand -base64 48")]);
  });

  it("資料庫裡的系統管理員仍能用預設密碼登入時，說明要重建（down -v 會清掉資料）", async () => {
    const store = await storeWithAdmin(DEV_ADMIN_PASSWORD);

    const problems = await publicDefaultProblems(store, live);

    expect(problems).toEqual([expect.stringMatching(/ADMIN_PASSWORD[\s\S]*docker compose down -v[\s\S]*清空/)]);
  });

  it("系統管理員帳號不是 ADMIN_USERNAME（之後改過環境變數）時，也檢查預設的 admin 帳號", async () => {
    const store = await storeWithAdmin(DEV_ADMIN_PASSWORD, "admin");

    expect(await publicDefaultProblems(store, { ...live, ADMIN_USERNAME: "boss" })).toHaveLength(1);
  });

  it("開發模式開著時不檢查（本機開發可以用預設值）", async () => {
    const store = await storeWithAdmin(DEV_ADMIN_PASSWORD);

    expect(await publicDefaultProblems(store, { ...live, DEV_MODE: "true", SESSION_SECRET: DEV_SESSION_SECRET })).toEqual([]);
  });

  it("有問題時記錄並拒絕啟動，錯誤訊息列出每一項怎麼修", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = await storeWithAdmin(DEV_ADMIN_PASSWORD);

    await expect(assertNoPublicDefaults(store, { ...live, SESSION_SECRET: DEV_SESSION_SECRET })).rejects.toThrow(
      /拒絕啟動[\s\S]*SESSION_SECRET[\s\S]*ADMIN_PASSWORD/,
    );
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("拒絕啟動"));

    errors.mockClear();
    await expect(assertNoPublicDefaults(await storeWithAdmin("a-strong-admin-password"), live)).resolves.toBeUndefined();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
