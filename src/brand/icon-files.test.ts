// 檢查 npm run brand:icons 產生並 commit 的圖示檔：Next.js 依檔名（src/app/icon.svg、apple-icon.png、favicon.ico）
// 自動在每頁 <head> 加上連結，所以檔名、尺寸錯了就等於沒有 favicon。
// 限制：icon.svg 會和原稿比對內容；PNG 和 ICO 只檢查尺寸（rsvg-convert 的輸出不保證每版相同），
// 改了 assets/brand/ 的原稿要記得重跑 npm run brand:icons。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decodeIco, pngSize } from "./ico";
import { APPLE_ICON_PNG, FAVICON_ICO, ICON_SOURCE, ICON_SVG, servedSvg } from "./icon-files";

const repoFile = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)));

describe("產生的網站圖示", () => {
  it("apple-icon.png 是 180×180 的 PNG", () => {
    expect(pngSize(repoFile(APPLE_ICON_PNG))).toEqual({ width: 180, height: 180 });
  });

  it("favicon.ico 內含 16×16 和 32×32 兩張 PNG", () => {
    expect(decodeIco(repoFile(FAVICON_ICO)).map(pngSize)).toEqual([
      { width: 16, height: 16 },
      { width: 32, height: 32 },
    ]);
  });

  it("icon.svg 和原稿 assets/brand/icon.svg 的圖形一致（改了原稿沒重新產生會失敗）", () => {
    const served = repoFile(ICON_SVG).toString("utf8");
    expect(served).toContain('viewBox="0 0 64 64"');
    expect(served).toBe(servedSvg(repoFile(ICON_SOURCE).toString("utf8")));
  });
});
