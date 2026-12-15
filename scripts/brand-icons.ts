// npm run brand:icons：從 assets/brand/ 的 SVG 原稿產生網站圖示，放到 Next.js App Router 認得的檔名：
//   src/app/icon.svg       瀏覽器分頁（assets/brand/icon.svg 去掉開頭註解）
//   src/app/favicon.ico    舊瀏覽器（assets/brand/icon.svg 轉成 16×16、32×32 PNG 包進 ICO）
//   src/app/apple-icon.png iOS 加到主畫面（assets/brand/apple-icon.svg 轉成 180×180）
// SVG 轉 PNG 用 rsvg-convert（macOS：brew install librsvg），和圖文選單圖片一樣。可以重複執行。

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { encodeIco } from "@/brand/ico";

const path = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));

function renderPng(svgPath: string, size: number): Buffer {
  return execFileSync("rsvg-convert", ["-w", String(size), "-h", String(size), path(svgPath)]);
}

function main(): void {
  const iconSvg = readFileSync(path("assets/brand/icon.svg"), "utf8");
  writeFileSync(path("src/app/icon.svg"), iconSvg.slice(iconSvg.indexOf("<svg")));
  writeFileSync(path("src/app/favicon.ico"), encodeIco([16, 32].map((size) => renderPng("assets/brand/icon.svg", size))));
  writeFileSync(path("src/app/apple-icon.png"), renderPng("assets/brand/apple-icon.svg", 180));
  console.log("完成：src/app/icon.svg、src/app/favicon.ico（16、32）、src/app/apple-icon.png（180）");
}

try {
  main();
} catch (err: unknown) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
