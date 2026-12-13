import type { User } from "@/reservation/types";
import type { LineMessage } from "./client";

// 官方帳號回覆和推播的文字。集中在這裡，方便之後統一調整語氣。

const text = (t: string): LineMessage => ({ type: "text", text: t });

export const replies = {
  askName: () => text("歡迎加入自走車預約！\n請回覆你的名字，讓管理者知道你是誰。"),
  askNameAgain: () => text("請回覆你的名字（傳一則文字訊息），讓管理者知道你是誰。"),
  invalidName: (reason: string) => text(`${reason}，請重新回覆你的名字。`),
  registered: (user: User) => text(`謝謝你，${user.name}！\n已送出，等管理者啟用。啟用後會通知你。`),
  stillPending: (user: User) => text(`${user.name}，你的資料已送出，等管理者啟用。啟用後會通知你。`),
  welcomeBackPending: (user: User) => text(`歡迎回來，${user.name}！\n你的資料已送出，等管理者啟用。啟用後會通知你。`),
  welcomeBackActive: (user: User) => text(`歡迎回來，${user.name}！\n點下方選單就能預約自走車。`),
  welcomeBackDisabled: (user: User) => text(`歡迎回來，${user.name}。\n你的帳號已停用，如有需要請聯絡管理者。`),
  notActivated: () => text("尚未啟用，請等管理者啟用後再使用。"),
  disabled: () => text("你的帳號已停用，如有需要請聯絡管理者。"),
  useMenu: () => text("請使用下方選單操作：「預約自走車」或「我的預約」。"),
  comingSoon: () => text("這個功能即將開放，敬請期待。"),
  activated: () => text("你現在可以預約了！\n點下方選單的「預約自走車」開始預約。"),
};
