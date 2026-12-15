// 檢查 npm run brand:icons 產生並 commit 的圖示檔：Next.js 依檔名（src/app/icon.svg、apple-icon.png、favicon.ico）
// 自動在每頁 <head> 加上 icon 連結，所以檔名、尺寸錯了就等於沒有 favicon。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { pngSize } from "./ico";

const repoFile = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)));

describe("產生的網站圖示", () => {
  it("apple-icon.png 是 180×180 的 PNG", () => {
    expect(pngSize(repoFile("src/app/apple-icon.png"))).toEqual({ width: 180, height: 180 });
  });

  it("favicon.ico 內含 16×16 和 32×32 兩張 PNG", () => {
    const ico = repoFile("src/app/favicon.ico");
    expect([...ico.subarray(0, 6)]).toEqual([0, 0, 1, 0, 2, 0]);
    const sizes = [0, 1].map((i) => {
      const entry = 6 + i * 16;
      const png = ico.subarray(ico.readUInt32LE(entry + 12), ico.readUInt32LE(entry + 12) + ico.readUInt32LE(entry + 8));
      return pngSize(png);
    });
    expect(sizes).toEqual([
      { width: 16, height: 16 },
      { width: 32, height: 32 },
    ]);
  });

  it("icon.svg 和原稿 assets/brand/icon.svg 的圖形一致（改了原稿沒重新產生會失敗）", () => {
    const source = repoFile("assets/brand/icon.svg").toString("utf8");
    const served = repoFile("src/app/icon.svg").toString("utf8");
    expect(served.trim()).toBe(source.slice(source.indexOf("<svg")).trim());
  });
});
