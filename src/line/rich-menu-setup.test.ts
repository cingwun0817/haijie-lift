import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { richMenuDefinition } from "./rich-menu";
import { RICH_MENU_IMAGE_PATH, setupRichMenu } from "./rich-menu-setup";

const TOKEN = "test-access-token";
const PLATFORM = "https://lift.example.com/";
const IMAGE = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const MENU_NAME = richMenuDefinition(PLATFORM).name;

type Call = { method: string; url: string; contentType: string | null; body: unknown };

/**
 * 假的 LINE API：記住目前有哪些圖文選單和預設選單，依請求回應。
 * fail 指定的請求（例如 "POST /v2/bot/user/all/richmenu/new-1"）回應 500。
 */
function fakeLine({ existing = [] as { richMenuId: string; name: string }[], fail = "" } = {}) {
  const calls: Call[] = [];
  const menus = [...existing];
  let created = 0;
  let defaultId: string | null = existing[0]?.richMenuId ?? null;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  async function fetch(url: string, init: RequestInit): Promise<Response> {
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    calls.push({
      method,
      url,
      contentType: headers.get("content-type"),
      body: typeof init.body === "string" ? JSON.parse(init.body) : init.body,
    });
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    const path = new URL(url).pathname;
    if (`${method} ${path}` === fail) return json({ message: "boom" }, 500);

    if (method === "POST" && path === "/v2/bot/richmenu/validate") return json({});
    if (method === "GET" && path === "/v2/bot/richmenu/list") return json({ richmenus: menus });
    if (method === "POST" && path === "/v2/bot/richmenu") {
      const richMenuId = `new-${++created}`;
      menus.push({ richMenuId, name: (JSON.parse(String(init.body)) as { name: string }).name });
      return json({ richMenuId });
    }
    const content = path.match(/^\/v2\/bot\/richmenu\/([^/]+)\/content$/);
    if (method === "POST" && content) return json({});
    const setDefault = path.match(/^\/v2\/bot\/user\/all\/richmenu\/([^/]+)$/);
    if (method === "POST" && setDefault) {
      defaultId = setDefault[1];
      return json({});
    }
    const del = path.match(/^\/v2\/bot\/richmenu\/([^/]+)$/);
    if (method === "DELETE" && del) {
      const i = menus.findIndex((m) => m.richMenuId === del[1]);
      if (i < 0) return json({ message: "not found" }, 404);
      menus.splice(i, 1);
      if (defaultId === del[1]) defaultId = null;
      return json({});
    }
    return json({ message: `unexpected ${method} ${path}` }, 404);
  }

  return { fetch, calls, menus, defaultId: () => defaultId };
}

const setup = (line: ReturnType<typeof fakeLine>) =>
  setupRichMenu({ accessToken: TOKEN, platformUrl: PLATFORM, image: IMAGE, fetch: line.fetch, log: () => {} });

describe("建立圖文選單", () => {
  it("用 rich-menu.ts 的定義建立選單、上傳 PNG 圖片，再設為預設選單", async () => {
    const line = fakeLine();

    const result = await setup(line);

    expect(result).toEqual({ richMenuId: "new-1", deleted: [] });
    expect(line.calls.find((c) => c.method === "POST" && c.url === "https://api.line.me/v2/bot/richmenu")?.body).toEqual(
      richMenuDefinition(PLATFORM),
    );
    expect(line.calls.find((c) => c.url.endsWith("/content"))).toEqual({
      method: "POST",
      url: "https://api-data.line.me/v2/bot/richmenu/new-1/content",
      contentType: "image/png",
      body: IMAGE,
    });
    expect(line.defaultId()).toBe("new-1");
    expect(line.menus).toEqual([{ richMenuId: "new-1", name: MENU_NAME }]);
  });

  it("重複執行時替換舊的：新的設為預設後，刪掉同名的舊選單，其他名字的選單不動", async () => {
    const line = fakeLine({
      existing: [
        { richMenuId: "old-1", name: MENU_NAME },
        { richMenuId: "old-2", name: MENU_NAME },
        { richMenuId: "other", name: "別的選單" },
      ],
    });

    const result = await setup(line);

    expect(result).toEqual({ richMenuId: "new-1", deleted: ["old-1", "old-2"] });
    expect(line.menus.map((m) => m.richMenuId)).toEqual(["other", "new-1"]);
    expect(line.defaultId()).toBe("new-1");
    // 先設好新的預設才刪舊的，換的過程中不會沒有選單
    const order = line.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);
    expect(order.indexOf("POST /v2/bot/user/all/richmenu/new-1")).toBeLessThan(order.indexOf("DELETE /v2/bot/richmenu/old-1"));
  });

  it("建立前先驗證選單定義；定義不合法時不建立任何選單", async () => {
    const line = fakeLine({ fail: "POST /v2/bot/richmenu/validate" });

    await expect(setup(line)).rejects.toThrow(/validate rich menu.*HTTP 500/);

    expect(line.calls.filter((c) => c.method !== "POST" || !c.url.endsWith("/validate"))).toEqual([]);
  });

  it.each([
    ["上傳圖片", "POST /v2/bot/richmenu/new-1/content"],
    ["設為預設", "POST /v2/bot/user/all/richmenu/new-1"],
  ])("%s失敗時，刪掉這次建立的選單、保留舊的，並丟出錯誤", async (_, fail) => {
    const line = fakeLine({ existing: [{ richMenuId: "old-1", name: MENU_NAME }], fail });

    await expect(setup(line)).rejects.toThrow(/HTTP 500/);

    expect(line.menus).toEqual([{ richMenuId: "old-1", name: MENU_NAME }]);
    expect(line.defaultId()).toBe("old-1");
  });

  it("某個舊選單刪不掉時，照樣刪其他的，新的維持預設；回傳實際刪掉的", async () => {
    const line = fakeLine({
      existing: [
        { richMenuId: "old-1", name: MENU_NAME },
        { richMenuId: "old-2", name: MENU_NAME },
      ],
      fail: "DELETE /v2/bot/richmenu/old-1",
    });

    const result = await setup(line);

    expect(result).toEqual({ richMenuId: "new-1", deleted: ["old-2"] });
    expect(line.menus.map((m) => m.richMenuId)).toEqual(["old-1", "new-1"]);
    expect(line.defaultId()).toBe("new-1");
  });

  it("附上的圖片是 PNG，尺寸和選單定義相同，符合 LINE 的規格（1 MB 以內、寬 800–2500、高 250 以上、寬高比 1.45 以上）", () => {
    const png = readFileSync(RICH_MENU_IMAGE_PATH);
    // PNG 簽章後第一個區塊是 IHDR，寬和高各 4 bytes
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
    const size = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };

    expect(size).toEqual(richMenuDefinition("https://lift.example.com/").size);
    expect(png.length).toBeLessThanOrEqual(1024 * 1024);
    expect(size.width).toBeGreaterThanOrEqual(800);
    expect(size.width).toBeLessThanOrEqual(2500);
    expect(size.height).toBeGreaterThanOrEqual(250);
    expect(size.width / size.height).toBeGreaterThanOrEqual(1.45);
  });
});
