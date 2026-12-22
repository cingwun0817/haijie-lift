import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "@/reservation/memory-store";
import { createReservationRules, type ReservationRules } from "@/reservation/rules";
import { createLineAdapter } from "./adapter";
import { createRecordingLineClient } from "./client";
import { createLineSimulator, type LineSimulator } from "./simulator";
import { testSerialNumber } from "@/reservation/test-serial";

const now = new Date("2026-12-13T09:00:00+08:00");
let rules: ReservationRules;
let sim: LineSimulator;
let line: ReturnType<typeof createLineAdapter>;

beforeEach(() => {
  rules = createReservationRules(createMemoryStore());
  const client = createRecordingLineClient();
  line = createLineAdapter({ rules, client, channelSecret: "", now: () => now });
  sim = createLineSimulator({ adapter: line, client, now: () => now });
});

/** 首次加入：回覆名字、電話，再按工種按鈕 */
async function join(lineUserId: string, name: string) {
  await sim.sendText(lineUserId, name);
  await sim.sendText(lineUserId, "0912345678");
  await sim.postback(lineUserId, { data: "action=trade&trade=partition", label: "隔間組裝" });
}

describe("LINE 模擬器", () => {
  it("新增的模擬使用者有一個 LINE user ID，可以列出", () => {
    const a = sim.addIdentity("測試甲");
    const b = sim.addIdentity("測試乙");

    expect(a.lineUserId).toMatch(/^U[0-9a-f]{32}$/);
    expect(a.lineUserId).not.toBe(b.lineUserId);
    expect(sim.identities()).toEqual([a, b]);
  });

  it("加好友、傳文字、點選單，依序看到自己送出的內容和系統的回覆", async () => {
    const { lineUserId } = sim.addIdentity("測試甲");

    await sim.follow(lineUserId);
    await join(lineUserId, "王小明");
    await sim.tapMenu(lineUserId, "reserve");

    expect(sim.transcript(lineUserId).map((e) => [e.from, e.kind, e.text])).toEqual([
      ["user", "follow", "加入好友"],
      ["bot", "reply", expect.stringContaining("請回覆你的名字")],
      ["user", "text", "王小明"],
      ["bot", "reply", expect.stringContaining("請回覆你的手機或電話號碼")],
      ["user", "text", "0912345678"],
      ["bot", "reply", expect.stringContaining("請選擇你的工種")],
      ["user", "postback", "隔間組裝"],
      ["bot", "reply", expect.stringContaining("已送出，等管理者啟用")],
      ["user", "postback", "預約自走車"],
      ["bot", "reply", expect.stringContaining("尚未啟用")],
    ]);
  });

  it("推播出現在收件人的對話中，不會出現在別人的對話", async () => {
    const a = sim.addIdentity("測試甲");
    const b = sim.addIdentity("測試乙");
    await join(a.lineUserId, "王小明");
    await join(b.lineUserId, "李小華");
    const user = await rules.queries.findUserByLineUserId(a.lineUserId);
    const result = await rules.commands.activateUser({ actor: { type: "admin", adminId: 1 }, now }, user!.id);
    if (!result.ok) throw new Error("setup failed");

    await line.deliverNotifications(result.notifications);

    expect(sim.transcript(a.lineUserId).at(-1)).toEqual(
      expect.objectContaining({ from: "bot", kind: "push", text: expect.stringContaining("你現在可以預約了") }),
    );
    expect(sim.transcript(b.lineUserId).some((e) => e.kind === "push")).toBe(false);
  });

  it("封鎖會記錄在對話中，重新加好友時接回原本的資料", async () => {
    const { lineUserId } = sim.addIdentity("測試甲");
    await join(lineUserId, "王小明");

    await sim.unfollow(lineUserId);
    await sim.follow(lineUserId);

    expect(sim.transcript(lineUserId).slice(-3).map((e) => [e.from, e.kind])).toEqual([
      ["user", "unfollow"],
      ["user", "follow"],
      ["bot", "reply"],
    ]);
    expect(await rules.queries.listUsers()).toHaveLength(1);
  });

  it("可以按快速回覆和 Flex 卡片上的按鈕：用日期選擇器挑開始日和結束日、選廠區，再按選車卡片上的「預約」", async () => {
    const { lineUserId } = sim.addIdentity("測試甲");
    await join(lineUserId, "王小明");
    const user = await rules.queries.findUserByLineUserId(lineUserId);
    const admin = { actor: { type: "admin" as const, adminId: 1 }, now };
    await rules.commands.activateUser(admin, user!.id);
    const site = await rules.commands.createSite(admin, { name: "北廠" });
    if (!site.ok) throw new Error("setup failed");
    await rules.commands.createLift(admin, { siteId: site.value.id, serialNumber: testSerialNumber(), code: "A-01", name: "一號車", note: "" });

    await sim.tapMenu(lineUserId, "reserve");
    // 對話記錄保留訊息原文，模擬器依此畫出快速回覆
    const picker = sim.transcript(lineUserId).at(-1)!;
    expect(picker.message?.quickReply?.items).toEqual([
      { type: "action", action: expect.objectContaining({ type: "datetimepicker", label: "選擇日期", data: "action=reserve" }) },
      { type: "action", action: expect.objectContaining({ type: "postback", label: "算了" }) },
    ]);

    await sim.postback(lineUserId, { data: "action=reserve", date: "2026-12-14", label: "選擇日期：2026-12-14" });
    const endPicker = sim.transcript(lineUserId).at(-1)!;
    expect(endPicker.text).toContain("請選擇結束日");
    expect(endPicker.message?.quickReply?.items).toEqual([
      { type: "action", action: expect.objectContaining({ type: "datetimepicker", data: "action=reserve-end&start=2026-12-14", max: "2026-12-27" }) },
      { type: "action", action: expect.objectContaining({ type: "postback", label: "算了" }) },
    ]);

    await sim.postback(lineUserId, { data: "action=reserve-end&start=2026-12-14", date: "2026-12-16", label: "選擇日期：2026-12-16" });
    const sites = sim.transcript(lineUserId).at(-1)!;
    expect(sites.text).toContain("請選擇廠區");
    const siteData = `action=site&site=${site.value.id}&start=2026-12-14&end=2026-12-16`;
    expect(sites.message?.quickReply?.items).toEqual([
      { type: "action", action: expect.objectContaining({ label: "北廠（1 台可預約）", data: siteData }) },
      { type: "action", action: expect.objectContaining({ type: "postback", label: "算了" }) },
    ]);

    await sim.postback(lineUserId, { data: siteData, label: "北廠" });
    const cards = sim.transcript(lineUserId).at(-1)!;
    expect(cards.text).toContain("12/14（一）–12/16（三），共 3 天");
    expect(cards.message).toEqual(expect.objectContaining({ type: "flex" }));

    const [, liftId] = /lift=(\d+)/.exec(JSON.stringify(cards.message))!;
    await sim.postback(lineUserId, { data: `action=book&lift=${liftId}&start=2026-12-14&end=2026-12-16`, label: "預約 北廠 A-01" });
    expect(sim.transcript(lineUserId).at(-1)!.text).toContain("要加備註嗎？");

    await sim.sendText(lineUserId, "早上 7 點到場");

    expect(sim.transcript(lineUserId).slice(-2).map((e) => [e.from, e.kind, e.text])).toEqual([
      ["user", "text", "早上 7 點到場"],
      ["bot", "reply", expect.stringContaining("預約成功")],
    ]);
    expect(JSON.stringify(sim.transcript(lineUserId).at(-1)!.message)).toContain("早上 7 點到場");
  });
});
