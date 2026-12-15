// npm run line:rich-menu：在正式的 LINE 官方帳號上建立圖文選單、上傳圖片、設為預設，並刪掉同名的舊選單。
// 需要 LINE_CHANNEL_ACCESS_TOKEN 和 APP_BASE_URL（「開啟平台」的網址），從環境變數或 .env 讀取。
// 設定步驟見 docs/line-setup.md。

import { readFileSync } from "node:fs";
import { platformUrl } from "@/lib/app-url";
import { setupRichMenu } from "@/line/rich-menu-setup";
import { RICH_MENU_IMAGE_PATH } from "@/line/rich-menu";

async function main(): Promise<void> {
  const accessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim();
  const url = platformUrl();
  const missing = [!accessToken && "LINE_CHANNEL_ACCESS_TOKEN", !url && "APP_BASE_URL（http(s) 網址）"].filter(Boolean);
  if (!accessToken || !url) {
    console.error(`請先在 .env 設定：${missing.join("、")}`);
    process.exit(1);
  }

  const { richMenuId, deleted } = await setupRichMenu({
    accessToken,
    platformUrl: url,
    image: readFileSync(RICH_MENU_IMAGE_PATH),
  });
  console.log(`完成：預設圖文選單是 ${richMenuId}（「開啟平台」→ ${url}）${deleted.length ? `，刪除了 ${deleted.length} 個舊選單` : ""}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
