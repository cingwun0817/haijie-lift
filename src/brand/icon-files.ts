// 網站圖示的原稿和輸出位置（相對 repo 根目錄），給 scripts/brand-icons.ts 和測試共用。
// 輸出的檔名是 Next.js App Router 的慣例：放在 src/app/ 就會自動加到每頁的 <head>。

export const ICON_SOURCE = "assets/brand/icon.svg";
export const APPLE_ICON_SOURCE = "assets/brand/apple-icon.svg";

export const ICON_SVG = "src/app/icon.svg";
export const FAVICON_ICO = "src/app/favicon.ico";
export const APPLE_ICON_PNG = "src/app/apple-icon.png";

export const FAVICON_SIZES = [16, 32] as const;
export const APPLE_ICON_SIZE = 180;

/** 原稿開頭有給維護者看的註解，網站上提供的 icon.svg 從 <svg> 開始。 */
export function servedSvg(source: string): string {
  return source.slice(source.indexOf("<svg"));
}
