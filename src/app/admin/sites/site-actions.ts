import { siteHasLiftsMessage, type Site } from "@/reservation/types";

/** 一個廠區可以做的操作 */
export type SiteAction = "edit" | "disable" | "enable";

/**
 * 按下停用後跳出的確認框。
 * - 可以停用：確認按鈕是危險樣式的「停用」，旁邊有「取消」。
 * - 還有未除役的自走車（blocked）：只說明原因（和規則模組擋下停用時的訊息相同，列出那些車的出廠序號），唯一的按鈕是「知道了」，按下去只關掉確認框、不停用。
 */
export type DisableSiteConfirm =
  | { title: string; description: string; blocked: false; okText: "停用"; danger: true }
  | { title: string; description: string; blocked: true; okText: "知道了"; danger: false };

export type SiteActions = {
  /** 依序列出；電腦版的按鈕和手機的「⋯」選單都從這裡產生 */
  actions: SiteAction[];
  /** 停用前的確認內容；不能停用時是 null。重新啟用不用確認 */
  disableConfirm: DisableSiteConfirm | null;
};

/** 一個廠區有哪些操作、怎麼排，以及停用前的確認內容；activeSerialNumbers 是未除役的自走車的出廠序號 */
export function siteActions(
  site: Pick<Site, "name" | "status"> & { activeSerialNumbers: readonly string[] },
): SiteActions {
  if (site.status === "disabled") return { actions: ["edit", "enable"], disableConfirm: null };
  return {
    actions: ["edit", "disable"],
    disableConfirm:
      site.activeSerialNumbers.length > 0
        ? {
            title: `還不能停用 ${site.name}`,
            description: siteHasLiftsMessage(site.name, site.activeSerialNumbers),
            blocked: true,
            okText: "知道了",
            danger: false,
          }
        : {
            title: `停用 ${site.name}？`,
            description: "停用後不能再把自走車放進這個廠區，之後可以重新啟用。",
            blocked: false,
            okText: "停用",
            danger: true,
          },
  };
}
