// 撤銷未充電違規時，平台寫給管理者看的通知說明。純函式，不讀資料庫。

/** 撤銷的推播結果：skipped 是沒有推播要送（當事人已停用） */
export type RevokeDelivery = "sent" | "failed" | "skipped";

export function revokeDelivery({ delivered, failed }: { delivered: number; failed: number }): RevokeDelivery {
  if (failed > 0) return "failed";
  return delivered > 0 ? "sent" : "skipped";
}

/** 撤銷成立後的提示 */
export function revokeNotice(userName: string, delivery: RevokeDelivery): { type: "success" | "warning"; text: string } {
  switch (delivery) {
    case "sent":
      return { type: "success", text: `已撤銷，已通知 ${userName}` };
    case "failed":
      return { type: "warning", text: `已撤銷，但通知 ${userName} 失敗` };
    case "skipped":
      return { type: "success", text: `已撤銷，${userName}已停用，不會收到通知` };
  }
}

/** 撤銷表單裡，原因欄下面的說明 */
export function revokeHint(userDisabled: boolean): string {
  return userDisabled ? "撤銷不能復原；當事人已停用，不會收到通知" : "撤銷不能復原，會通知當事人";
}
