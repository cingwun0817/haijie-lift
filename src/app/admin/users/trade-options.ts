import { TRADE_LABEL, TRADES, type Trade } from "@/reservation/types";

/** 編輯人員時的工種下拉選單，順序和聊天室的按鈕一樣 */
export const TRADE_OPTIONS: { value: Trade; label: string }[] = TRADES.map((t) => ({ value: t, label: TRADE_LABEL[t] }));
