// 在正式的官方帳號上建立圖文選單並設為預設（npm run line:rich-menu）。
// 用 rich-menu.ts 的定義：先建立新的、上傳圖片、設為預設，最後刪掉同名的舊選單，
// 重複執行時只會留下一個，換選單的過程中也不會出現沒有選單的空檔。
// https://developers.line.biz/en/reference/messaging-api/#rich-menu

import { callLineApi, type LineFetch } from "./messaging-api";
import { richMenuDefinition } from "./rich-menu";

const API = "https://api.line.me/v2/bot";
/** 上傳圖片用另一個網域 */
const DATA_API = "https://api-data.line.me/v2/bot";

export type RichMenuSetupOptions = {
  accessToken: string;
  /** 「開啟平台」要開的平台網址 */
  platformUrl: string;
  /** 圖文選單的 PNG 圖片 */
  image: Uint8Array<ArrayBuffer>;
  fetch?: LineFetch;
  log?: (message: string) => void;
};

export async function setupRichMenu({
  accessToken,
  platformUrl,
  image,
  fetch,
  log = console.log,
}: RichMenuSetupOptions): Promise<{ richMenuId: string; deleted: string[] }> {
  const api = { accessToken, fetch, timeoutMs: 30_000 };
  const call = (name: string, url: string, init: RequestInit) => callLineApi(name, url, init, api);
  const postJson = (name: string, url: string, body?: unknown) =>
    call(name, url, {
      method: "POST",
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });

  const definition = richMenuDefinition(platformUrl);
  await postJson("validate rich menu", `${API}/richmenu/validate`, definition);

  // 先記下同名的舊選單，等新的設為預設後再刪
  const list = (await (await call("get rich menu list", `${API}/richmenu/list`, { method: "GET" })).json()) as {
    richmenus: { richMenuId: string; name: string }[];
  };
  const old = list.richmenus.filter((m) => m.name === definition.name).map((m) => m.richMenuId);

  const created = (await (await postJson("create rich menu", `${API}/richmenu`, definition)).json()) as { richMenuId: string };
  const richMenuId = created.richMenuId;
  log(`已建立圖文選單 ${richMenuId}`);

  try {
    await call("upload rich menu image", `${DATA_API}/richmenu/${richMenuId}/content`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: image,
    });
    log("已上傳圖片");

    await postJson("set default rich menu", `${API}/user/all/richmenu/${richMenuId}`);
    log("已設為預設圖文選單");
  } catch (err) {
    // 沒有設成預設的選單留著也沒用，刪掉，舊的選單維持原狀
    await call("delete rich menu", `${API}/richmenu/${richMenuId}`, { method: "DELETE" }).catch((cleanupErr: unknown) =>
      log(`刪除這次建立的選單 ${richMenuId} 失敗，請手動刪除：${String(cleanupErr)}`),
    );
    throw err;
  }

  for (const id of old) {
    await call("delete rich menu", `${API}/richmenu/${id}`, { method: "DELETE" });
    log(`已刪除舊的圖文選單 ${id}`);
  }

  return { richMenuId, deleted: old };
}
