// 從平台開啟官方帳號的聊天室並填好文字（LINE URL scheme）。不依賴伺服器，畫面也能用。
// https://developers.line.biz/en/docs/messaging-api/using-line-url-scheme/

/** 加好友連結的路徑：/R/ti/p/@xxxxxxx，@ 可能已經編碼成 %40 */
const ADD_FRIEND_PATH = /^\/(?:R\/)?ti\/p\/([^/]+)\/?$/;

/**
 * 從加好友連結（LINE_ADD_FRIEND_URL）取得官方帳號 ID，包含開頭的 @。
 * 沒有設定，或取不出來時（例如 lin.ee 短網址）是 null。
 */
export function officialAccountId(addFriendUrl: string | undefined): string | null {
  try {
    const url = new URL(addFriendUrl ?? "");
    const encoded = url.hostname === "line.me" ? ADD_FRIEND_PATH.exec(url.pathname)?.[1] : undefined;
    const id = decodeURIComponent(encoded ?? "");
    return /^@[\w.-]+$/.test(id) ? id : null;
  } catch {
    // 不是網址，或百分比編碼壞掉
    return null;
  }
}

/** 開啟官方帳號的聊天室，輸入框填好 text；使用者按傳送才會送出。只支援 iOS 和 Android 的 LINE */
export function oaMessageUrl(accountId: string, text: string): string {
  return `https://line.me/R/oaMessage/${encodeURIComponent(accountId)}/?${encodeURIComponent(text)}`;
}

/** 這台裝置能不能用 oaMessageUrl 開啟 LINE：手機和平板可以，電腦不行 */
export function opensLineApp({ userAgent, maxTouchPoints }: Pick<Navigator, "userAgent" | "maxTouchPoints">): boolean {
  if (/iPhone|iPad|iPod|Android/i.test(userAgent)) return true;
  // iPad 的 Safari 預設自稱是 Mac，但 Mac 沒有觸控螢幕
  return /Macintosh/.test(userAgent) && maxTouchPoints > 1;
}
