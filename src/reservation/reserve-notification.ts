// 管理者補登時要不要發送 LINE 通知：規則層和補登表單共用的判斷。瀏覽器端也會引入，不能引入伺服器端的東西。

/** 不發送的原因：past 是整段日期都已經過去，self 是替自己補登；兩個同時成立時是 past */
export type ReserveNotificationSkipReason = "past" | "self";

export type ReserveNotificationDecision = { send: true } | { send: false; reason: ReserveNotificationSkipReason };

/**
 * 補登成功後要不要發送 LINE 通知給預約人：結束日是今天或之後，而且預約人不是操作的人時才發送。
 * endDate 和 today 是台灣時間的日期（YYYY-MM-DD）；operatorUserId 是操作者的使用者 id，系統管理員沒有綁 LINE，是 null。
 */
export function reserveNotificationDecision(input: {
  endDate: string;
  userId: number;
  operatorUserId: number | null;
  today: string;
}): ReserveNotificationDecision {
  if (input.endDate < input.today) return { send: false, reason: "past" };
  if (input.userId === input.operatorUserId) return { send: false, reason: "self" };
  return { send: true };
}
