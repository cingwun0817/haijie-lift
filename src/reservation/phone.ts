// 電話的基本格式檢查。聊天室和後台共用，所以不依賴伺服器端的模組。

/** 說明格式時用的例子 */
export const PHONE_EXAMPLE = "0912345678";

/**
 * 把使用者輸入的電話整理成只有數字（國際碼可以帶 +）：全形數字轉半形，
 * 去掉空白、連字號、括號和點。格式不對時回傳 null。
 *
 * 只做基本檢查：台灣的手機或市話（0 開頭、共 9–10 碼），或 +886 開頭的國際格式。
 */
export function normalizePhone(raw: string): string | null {
  const halfWidth = raw.replace(/[０-９＋]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  const phone = halfWidth.replace(/[\s\-–—().（）]/g, "");
  return /^(0\d{8,9}|\+886\d{8,9})$/.test(phone) ? phone : null;
}

export const PHONE_FORMAT_MESSAGE = `電話格式不正確，請輸入像 ${PHONE_EXAMPLE} 的號碼`;
