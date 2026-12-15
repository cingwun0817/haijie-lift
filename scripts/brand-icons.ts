// npm run brand:icons：從 assets/brand/ 的 SVG 原稿產生網站圖示，放到 Next.js App Router 認得的檔名：
//   src/app/icon.svg       瀏覽器分頁（assets/brand/icon.svg 去掉開頭註解）
//   src/app/favicon.ico    舊瀏覽器（assets/brand/icon.svg 轉成 16×16、32×32 PNG 包進 ICO）
//   src/app/apple-icon.png iOS 加到主畫面（assets/brand/apple-icon.svg 轉成 180×180）
// 路徑定義在 src/brand/icon-files.ts。SVG 轉 PNG 用 rsvg-convert（macOS：brew install librsvg），和圖文選單圖片一樣。可以重複執行。

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { encodeIco } from "@/brand/ico";
import {
  APPLE_ICON_PNG,
  APPLE_ICON_SIZE,
  APPLE_ICON_SOURCE,
  FAVICON_ICO,
  FAVICON_SIZES,
  ICON_SOURCE,
  ICON_SVG,
  servedSvg,
} from "@/brand/icon-files";

const repoPath = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));

function renderPng(svgPath: string, size: number): Buffer {
  return execFileSync("rsvg-convert", ["-w", String(size), "-h", String(size), repoPath(svgPath)]);
}

function main(): void {
  writeFileSync(repoPath(ICON_SVG), servedSvg(readFileSync(repoPath(ICON_SOURCE), "utf8")));
  writeFileSync(repoPath(FAVICON_ICO), encodeIco(FAVICON_SIZES.map((size) => renderPng(ICON_SOURCE, size))));
  writeFileSync(repoPath(APPLE_ICON_PNG), renderPng(APPLE_ICON_SOURCE, APPLE_ICON_SIZE));
  console.log(`完成：${ICON_SVG}、${FAVICON_ICO}（${FAVICON_SIZES.join("、")}）、${APPLE_ICON_PNG}（${APPLE_ICON_SIZE}）`);
}

try {
  main();
} catch (err: unknown) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
