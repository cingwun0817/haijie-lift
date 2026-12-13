import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { openTestDatabase } from "@/db/test-database";
import { createMariaDbStore } from "./mariadb-store";
import { createReservationRules, type ReservationRules } from "./rules";
import type { CommandContext } from "./types";

const db = openTestDatabase();
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now: new Date("2026-12-13T01:00:00Z") };
let rules: ReservationRules;

beforeEach(async () => {
  await db.reset();
  rules = createReservationRules(createMariaDbStore(db.pool));
});

afterAll(() => db.close());

describe("預約規則模組（MariaDB）", () => {
  it("同時新增同一個編號，只有一筆成功，另一筆回報編號重複", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => rules.commands.createLift(admin, { code: "A-01", name: `車 ${i}`, note: "" })),
    );

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.error.code)).toEqual(Array(4).fill("lift_code_taken"));
    expect(await rules.queries.listLifts()).toHaveLength(1);
    expect(await rules.queries.listAuditLog()).toHaveLength(1);
  });

  it("新增與修改的操作紀錄寫入資料庫並可讀回", async () => {
    const created = await rules.commands.createLift(admin, { code: "A-01", name: "一號車", note: "" });
    if (!created.ok) throw new Error("setup failed");
    await rules.commands.updateLift(admin, created.value.id, { name: "一號車", note: "新備註" });

    expect((await rules.queries.listAuditLog()).map((e) => e.action)).toEqual(["lift.updated", "lift.created"]);
  });
});
