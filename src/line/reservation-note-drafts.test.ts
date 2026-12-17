import { describe, expect, it } from "vitest";
import { createMemoryReservationNoteDrafts, RESERVATION_NOTE_DRAFT_TTL_MS } from "./reservation-note-drafts";

const t0 = new Date("2026-12-13T09:00:00+08:00");
const at = (ms: number) => new Date(t0.getTime() + ms);

describe("按下「預約」後等待備註的狀態", () => {
  it("記下要預約的車和一段日期；刪除後就沒有了", () => {
    const drafts = createMemoryReservationNoteDrafts();
    drafts.set("U1", { liftId: 7, startDate: "2026-12-14", endDate: "2026-12-16" }, t0);

    expect(drafts.get("U1", t0)).toEqual({ liftId: 7, startDate: "2026-12-14", endDate: "2026-12-16", expiresAt: at(RESERVATION_NOTE_DRAFT_TTL_MS) });
    expect(drafts.get("U2", t0)).toBeNull();
    drafts.delete("U1");
    expect(drafts.get("U1", t0)).toBeNull();
  });

  it("超過 30 分鐘就過期，之後的文字不再當成備註", () => {
    const drafts = createMemoryReservationNoteDrafts();
    drafts.set("U1", { liftId: 7, startDate: "2026-12-14", endDate: "2026-12-16" }, t0);

    expect(drafts.get("U1", at(RESERVATION_NOTE_DRAFT_TTL_MS - 1))).not.toBeNull();
    expect(drafts.get("U1", at(RESERVATION_NOTE_DRAFT_TTL_MS))).toBeNull();
  });
});
