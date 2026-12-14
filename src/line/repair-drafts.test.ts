import { describe, expect, it } from "vitest";
import { createMemoryRepairDrafts, REPAIR_DRAFT_TTL_MS } from "./repair-drafts";

const t0 = new Date("2026-12-13T09:00:00+08:00");
const at = (ms: number) => new Date(t0.getTime() + ms);

describe("報修進行到一半的狀態", () => {
  it("選好車後記下這台車；刪除後就沒有了", () => {
    const drafts = createMemoryRepairDrafts();
    drafts.set("U1", 7, t0);

    expect(drafts.get("U1", t0)).toEqual({ liftId: 7, expiresAt: at(REPAIR_DRAFT_TTL_MS) });
    expect(drafts.get("U2", t0)).toBeNull();
    drafts.delete("U1");
    expect(drafts.get("U1", t0)).toBeNull();
  });

  it("超過 30 分鐘就過期，不再當成報修", () => {
    const drafts = createMemoryRepairDrafts();
    drafts.set("U1", 7, t0);

    expect(drafts.get("U1", at(REPAIR_DRAFT_TTL_MS - 1))).not.toBeNull();
    expect(drafts.get("U1", at(REPAIR_DRAFT_TTL_MS))).toBeNull();
  });

  it("重新選車時覆寫成新的車，並重新計時", () => {
    const drafts = createMemoryRepairDrafts();
    drafts.set("U1", 7, t0);
    drafts.set("U1", 8, at(60_000));

    expect(drafts.get("U1", at(REPAIR_DRAFT_TTL_MS + 1))).toEqual({ liftId: 8, expiresAt: at(60_000 + REPAIR_DRAFT_TTL_MS) });
  });
});
