import { describe, expect, it } from "vitest";
import { reserveNotificationDecision } from "./reserve-notification";

const today = "2026-12-22";
const decide = (endDate: string, userId = 7, operatorUserId: number | null = 1) =>
  reserveNotificationDecision({ endDate, userId, operatorUserId, today });

describe("補登要不要發送 LINE 通知（#202）", () => {
  it("結束日是今天或之後時發送", () => {
    expect(decide("2026-12-22")).toEqual({ send: true });
    expect(decide("2026-12-25")).toEqual({ send: true });
  });

  it("結束日是昨天時不發送，原因是日期已經過去", () => {
    expect(decide("2026-12-21")).toEqual({ send: false, reason: "past" });
  });

  it("替自己補登時不發送，原因是本人操作", () => {
    expect(decide("2026-12-25", 7, 7)).toEqual({ send: false, reason: "self" });
  });

  it("整段都是過去、又是替自己補登時，原因是日期已經過去", () => {
    expect(decide("2026-12-21", 7, 7)).toEqual({ send: false, reason: "past" });
  });

  it("系統管理員沒有自己的使用者，替別人補登時照樣發送", () => {
    expect(decide("2026-12-22", 7, null)).toEqual({ send: true });
  });
});
