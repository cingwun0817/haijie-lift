// 變更自走車狀態的確認框說明（#281）：和 LINE 選車卡片（只列整段可以預約的車）、車況表現在的行為一致。
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LiftStatus } from "@/reservation/types";
import { StatusNote } from "./status-note";

const textOf = (to: LiftStatus) => renderToStaticMarkup(createElement(StatusNote, { to })).replace(/<[^>]+>/g, "");

describe("變更自走車狀態的確認框說明", () => {
  it("設為維修中：LINE 選車卡片不會列出，只有車況表標示「維修中」", () => {
    expect(textOf("maintenance")).toBe(
      "維修中的自走車不能被預約，LINE 選車卡片不會列出，車況表會標示「維修中」。之後可以再解除維修中，重新開放預約。",
    );
  });

  it("除役：不能復原，不再出現在 LINE 選車卡片上", () => {
    expect(textOf("retired")).toContain("除役後不能復原。這台車不再出現在 LINE 選車卡片上；");
  });
});
