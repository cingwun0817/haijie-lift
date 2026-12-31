import { describe, expect, it } from "vitest";
import {
  RESERVATION_NOTE_MAX_LENGTH,
  SITE_NAME_MAX_LENGTH,
  type Lift,
  type LiftDay,
  type MyReservation,
  type RangeAvailableLift,
  type ReservationView,
  type Site,
} from "@/reservation/types";
import type { FlexBox, FlexBubble, FlexButton, FlexMessage, FlexText, LineMessage, PostbackAction } from "./client";
import { bookAction, bookAnotherAction, cancelAction, repairLiftAction } from "./adapter";
import { COLOR, jsonBytes, LINE_LIMITS, LIST_BUTTON_LABEL_MAX, listLiftLabel } from "./flex";
import { MY_RESERVATIONS_PAGE_SIZE, RESERVED_REMINDER_MAX, replies } from "./replies";

// 訊息組裝（Flex JSON、快速回覆）的單元測試：結構、顏色、按鈕，以及 LINE 的大小和數量上限。

const DATE = "2026-12-14";
const site = (name = "北廠", id = 1): Site => ({ id, name, status: "active" });
/** 聊天室以「廠區＋出廠序號」稱呼自走車：第二個參數是出廠序號，車號固定是「C-id」，期望的文字看得出用的不是車號 */
const lift = (id: number, serialNumber: string, name = `${id} 號車`, siteId = 1): Lift => ({
  id,
  siteId,
  serialNumber,
  code: `C-${id}`,
  name,
  note: "",
  status: "available",
});

function reservation(id: number, liftId: number, userId: number, userName: string, date = DATE): ReservationView {
  return {
    id,
    startDate: date,
    endDate: date,
    liftId,
    siteId: 1,
    liftCode: `L${liftId}`,
    liftSerialNumber: `SN-${liftId}`,
    userId,
    status: "active",
    activeRange: { from: date, to: date },
    activeDays: 1,
    createdAt: new Date("2026-12-13T09:00:00+08:00"),
    createdBy: { type: "user", userId },
    note: "",
    splitFromId: null,
    cancelledAt: null,
    cancelledBy: null,
    userName,
    userPhone: null,
    userTrade: null,
  } as ReservationView;
}

const day = (l: Lift, state: LiftDay["state"] = "available", r: ReservationView | null = null, s = site()): LiftDay => ({
  lift: l,
  site: s,
  state,
  reservation: r,
});

/** 選車卡片上的一台：整段都可以預約，openRepairs 是待處理報修的件數 */
const avail = (l: Lift, openRepairs = 0, s = site()): RangeAvailableLift => ({ lift: l, site: s, openRepairs });

const RANGE = { from: DATE, to: "2026-12-16" };
/** 最長的一段（14 天） */
const LONGEST_RANGE = { from: DATE, to: "2026-12-27" };

const action = (label: string, data = "action=x"): PostbackAction => ({ type: "postback", label, data, displayText: label });
const another = action("同一段日期再預約一台", "action=site&site=1&start=2026-12-14&end=2026-12-14&again=1");

function bubbleOf(message: LineMessage): FlexBubble {
  if (message.type !== "flex" || message.contents.type !== "bubble") throw new Error("不是一張泡泡");
  return message.contents;
}

function texts(node: unknown): FlexText[] {
  if (!node || typeof node !== "object") return [];
  const n = node as { type?: string; contents?: unknown; header?: unknown; body?: unknown; footer?: unknown };
  if (n.type === "text") return [n as FlexText];
  return [n.header, n.body, n.footer, ...(Array.isArray(n.contents) ? n.contents : [])].flatMap(texts);
}

function buttons(node: unknown): FlexButton[] {
  if (!node || typeof node !== "object") return [];
  const n = node as { type?: string; contents?: unknown; header?: unknown; body?: unknown; footer?: unknown };
  if (n.type === "button") return [n as FlexButton];
  return [n.header, n.body, n.footer, ...(Array.isArray(n.contents) ? n.contents : [])].flatMap(buttons);
}

/** 選車卡片、報修選車的每一列 */
const rowsOf = (message: LineMessage) => (bubbleOf(message).body?.contents ?? []) as FlexBox[];

describe("選車卡片（Flex）", () => {
  it("一張泡泡列出整段都可以預約的車，各附「預約」；可預約綠、已有人報修黃；標題寫出日期範圍和天數", () => {
    const lifts = [avail(lift(1, "A-01")), avail(lift(2, "A-02"), 1)];

    const message = replies.liftCards(RANGE, lifts, (l) => bookAction(l.lift.id, listLiftLabel(l.site.name, l.lift.serialNumber), RANGE));

    expect(message.contents.type).toBe("bubble");
    const rows = rowsOf(message);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => [texts(r)[2].text, texts(r)[2].color])).toEqual([
      ["可預約", COLOR.ok],
      ["已有人報修", COLOR.warn],
    ]);
    expect(rows.map((r) => buttons(r).map((b) => b.action.label))).toEqual([["預約"], ["預約"]]);
    expect(texts(rows[0]).map((t) => t.text).slice(0, 2)).toEqual(["北廠 A-01", "1 號車"]);
    expect(texts(message.contents).map((t) => t.text)).toEqual(
      expect.arrayContaining(["12/14（一）–12/16（三），共 3 天", "北廠 可以預約的自走車", "整段都可以預約：2 台"]),
    );
    expect(message.altText).toBe("12/14（一）–12/16（三），共 3 天 北廠可以預約的自走車：2 台");
  });

  it.each([
    ["中文（3 bytes）", "北"],
    ["表情符號（4 bytes）", "🚧"],
  ])(
    "最壞情況：30 台全部可以預約又都有人報修、所有欄位都是最長值（%s），仍是一張泡泡，大小留一成餘量在 30 KB 內",
    (_, ch) => {
      const lifts = worstCaseDays(ch).map((d) => avail(d.lift, 1, d.site));
      const message = replies.liftCards(LONGEST_RANGE, lifts, (l) =>
        bookAction(l.lift.id, listLiftLabel(l.site.name, l.lift.serialNumber), LONGEST_RANGE),
      );

      expect(message.contents.type).toBe("bubble");
      expect(rowsOf(message)).toHaveLength(30);
      expect(rowsOf(message).every((r) => buttons(r).length === 1)).toBe(true);
      expect(jsonBytes(message.contents)).toBeLessThanOrEqual(WORST_CASE_BUDGET);
      expectWithinLimits(message);
    },
  );

  it("前段相同、只有結尾不同的長出廠序號和廠區名，截斷後在卡片和預約按鈕上仍能區分", () => {
    const longSite = site("第一工區北棟地下二樓停車場", 1);
    const lifts = [
      avail(lift(1, "JLG-1930ES-A-001"), 0, longSite),
      avail(lift(2, "JLG-1930ES-A-002"), 0, longSite),
      avail(lift(3, "JLG-1930ES-B-001"), 0, longSite),
    ];

    const message = replies.liftCards(RANGE, lifts, (x) => bookAction(x.lift.id, listLiftLabel(x.site.name, x.lift.serialNumber), RANGE));

    const titles = rowsOf(message).map((r) => texts(r)[0].text);
    expect(titles).toEqual(["第一工區…二樓停車場 JLG-193…S-A-001", "第一工區…二樓停車場 JLG-193…S-A-002", "第一工區…二樓停車場 JLG-193…S-B-001"]);
    const shown = buttons(message.contents).map((b) => (b.action as PostbackAction).displayText);
    expect(new Set(shown).size).toBe(3);
    expect(shown[1]).toBe("預約 第一工區…二樓停車場 JLG-193…S-A-002 · 12/14–12/16");
    // 兩個不同的廠區名，前段相同時也能區分
    expect(listLiftLabel("第一工區北棟地下一樓停車場", "A-01")).toBe("第一工區…一樓停車場 A-01");
  });

  it("列表上的「廠區＋出廠序號」和按鈕的 displayText 用截短的稱呼，太長時從中間加「…」；按鈕帶開始日和結束日", () => {
    const [d] = worstCaseDays("北");

    const message = replies.liftCards(RANGE, [avail(d.lift, 0, d.site)], (x) =>
      bookAction(x.lift.id, listLiftLabel(x.site.name, x.lift.serialNumber), RANGE),
    );

    // 從中間截斷：廠區 10 字、出廠序號 15 字，保留開頭和結尾
    const short = `${"北".repeat(4)}…${"北".repeat(5)} ${"北".repeat(7)}…${"北".repeat(5)}00`;
    expect(texts(rowsOf(message)[0])[0].text).toBe(short);
    expect(buttons(message.contents)[0].action).toEqual({
      type: "postback",
      label: "預約",
      data: `action=book&lift=${d.lift.id}&start=2026-12-14&end=2026-12-16`,
      displayText: `預約 ${short} · 12/14–12/16`,
    });
  });
});

/** 每列字數上限換算成的預算：LINE 的 30 KB 再留一成餘量 */
const WORST_CASE_BUDGET = 27_000;

/**
 * 最壞情況的 30 台車：廠區名 20 字、出廠序號和車號各 64 字、名稱 255 字（系統允許的最長值），id 用 6 位數，
 * 全部可預約（每列都有按鈕）。ch 是填滿欄位用的字。
 */
function worstCaseDays(ch: string): LiftDay[] {
  const longSite = { ...site(ch.repeat(SITE_NAME_MAX_LENGTH)), id: 999_999 };
  return Array.from({ length: 30 }, (_, i) =>
    day(
      { ...lift(999_900 + i, `${ch.repeat(62)}${String(i).padStart(2, "0")}`, ch.repeat(255)), code: `${ch.repeat(62)}${String(i).padStart(2, "0")}`, siteId: longSite.id },
      "available",
      null,
      longSite,
    ),
  );
}

/** altText、按鈕文字、postback data、displayText 都在 LINE 的上限內 */
function expectWithinLimits(message: FlexMessage) {
  expect([...message.altText].length).toBeLessThanOrEqual(LINE_LIMITS.altText);
  for (const b of buttons(message.contents)) {
    expect([...b.action.label].length).toBeLessThanOrEqual(LINE_LIMITS.buttonLabel);
    if (b.action.type === "postback") {
      expect(b.action.data.length).toBeLessThanOrEqual(300);
      expect([...(b.action.displayText ?? "")].length).toBeLessThanOrEqual(LINE_LIMITS.displayText);
    }
  }
}

describe("快速回覆", () => {
  const giveUp = action("算了", "action=reserve-give-up");

  it("預約選廠區：用快速回覆，按鈕文字截在 20 個字內，後綴的台數保持完整", () => {
    const sites = [
      { site: site("北廠", 1), free: 3 },
      { site: site("一二三四五六七八九十一二三四五六七八九十", 2), free: 12 },
      { site: site("南廠", 3), free: 0 },
    ];

    const message = replies.pickSite(RANGE, sites, (s, label) => action(label, `action=site&site=${s.id}`), giveUp);

    expect(message.type).toBe("text");
    const labels = message.quickReply!.items.map((i) => i.action.label);
    expect(labels).toEqual(["北廠（3 台可預約）", "一二三四五六七八九十…（12 台可預約）", "南廠（已無空車）", "算了"]);
    for (const label of labels) expect([...label].length).toBeLessThanOrEqual(LINE_LIMITS.quickReplyLabel);
  });

  const manySites = (count: number) => Array.from({ length: count }, (_, i) => ({ site: site(`廠區${i + 1}`, i + 1), free: 1, lifts: 1 }));

  it("預約選廠區：12 個廠區加上「算了」剛好 13 個，仍用快速回覆，全部列出", () => {
    const message = replies.pickSite(RANGE, manySites(12), (s) => action(s.name), giveUp);

    expect(message.type).toBe("text");
    expect(message.quickReply!.items.map((i) => i.action.label)).toEqual([...manySites(12).map((s) => s.site.name), "算了"]);
  });

  it("預約選廠區：13 個廠區改用一張附按鈕的 Flex 卡片，每個廠區都列出，「算了」在最下面", () => {
    const message = replies.pickSite(RANGE, manySites(13), (s) => action(s.name), giveUp);

    expect(message.type).toBe("flex");
    expect(message.quickReply).toBeUndefined();
    const listed = buttons((message as FlexMessage).contents);
    expect(listed.map((b) => b.action.label)).toEqual([...manySites(13).map((s) => s.site.name), "算了"]);
    expect(listed.at(-1)!.style).toBe("secondary");
  });

  it.each([
    ["報修", replies.repairPickSite],
    ["未充電回報", replies.unchargedPickSite],
  ])("%s選廠區沒有「算了」：13 個廠區仍用快速回覆，超過才改用 Flex 卡片", (_, build) => {
    const names = (count: number) => manySites(count).map((s) => s.site.name);
    const quick = build(manySites(13), (s) => action(s.name));
    expect(quick.quickReply!.items.map((i) => i.action.label)).toEqual(names(13));

    const card = build(manySites(14), (s) => action(s.name));
    expect(card.type).toBe("flex");
    expect(buttons((card as FlexMessage).contents).map((b) => b.action.label)).toEqual(names(14));
  });

  it.each([
    ["預約選廠區", (sites: { site: Site; free: number }[]) => replies.pickSite(RANGE, sites, (s, label) => action(label), giveUp), "（30 台可預約）"],
    [
      "報修選廠區",
      (sites: { site: Site; free: number }[]) =>
        replies.repairPickSite(sites.map(({ site: s, free }) => ({ site: s, lifts: free })), (s, label) => action(label)),
      "（30 台）",
    ],
  ])("廠區超過 13 個的 Flex 卡片（%s）：廠區名 20 字時，按鈕文字仍在手機一列放得下的字數內，後綴的台數保持完整", (_, build, suffix) => {
    const sites = Array.from({ length: 14 }, (_, i) => ({ site: site("一二三四五六七八九十".repeat(2), i + 1), free: 30 }));

    const message = build(sites);

    expect(message.type).toBe("flex");
    const labels = buttons((message as FlexMessage).contents).map((b) => b.action.label).filter((label) => label !== "算了");
    expect(labels).toHaveLength(14);
    for (const label of labels) {
      expect([...label].length).toBeLessThanOrEqual(15);
      expect(label.endsWith(suffix)).toBe(true);
    }
  });

  it("工種、日期選擇器、不用備註、報修選廠區、不報修了都是快速回覆", () => {
    const trades = ["隔間組裝", "方管", "灌漿", "批土"].map((t) => action(t));
    expect(replies.askTrade(trades).quickReply!.items.map((i) => i.action.label)).toEqual(["隔間組裝", "方管", "灌漿", "批土"]);

    const picker = replies.pickDate({ from: "2026-12-13", to: "2026-12-27" }, "action=reserve", giveUp);
    expect(picker.quickReply!.items).toEqual([
      {
        type: "action",
        action: { type: "datetimepicker", label: "選擇日期", data: "action=reserve", mode: "date", initial: "2026-12-13", min: "2026-12-13", max: "2026-12-27" },
      },
      { type: "action", action: giveUp },
    ]);

    const skip = action("不用備註，直接預約");
    expect(replies.askReservationNote(RANGE, "北廠 A-01", skip, giveUp).quickReply!.items.map((i) => i.action)).toEqual([skip, giveUp]);
    expect(replies.reservationNoteRequired(skip, giveUp).quickReply!.items.map((i) => i.action)).toEqual([skip, giveUp]);
    expect(replies.reservationNoteInvalid("備註最多 200 個字", skip, giveUp).quickReply!.items.map((i) => i.action)).toEqual([skip, giveUp]);

    const repairSites = replies.repairPickSite([{ site: site(), lifts: 2 }], (_, label) => action(label));
    expect(repairSites.quickReply!.items.map((i) => i.action.label)).toEqual(["北廠（2 台）"]);

    const cancel = action("不報修了");
    expect(replies.askRepairDescription("北廠 A-01", cancel).quickReply!.items[0].action).toEqual(cancel);
    expect(replies.repairDescriptionRequired(cancel).quickReply!.items[0].action).toEqual(cancel);
    expect(replies.repairDescriptionInvalid("故障描述最多 500 個字", cancel).quickReply!.items[0].action).toEqual(cancel);
  });
});

describe("收據（Flex）", () => {
  it("預約收據列出日期、廠區、自走車、備註，附「我的預約」和「同一段日期再預約一台」按鈕", () => {
    const my = action("我的預約", "action=my-reservations");

    const message = replies.reserved({ ...reservation(1, 1, 7, "王小明"), note: "早上 7 點到場" }, lift(1, "A-01", "一號車"), site(), my, another);

    expect(message.altText).toBe("預約成功：12/14（一） 北廠 A-01");
    expect(texts(message.contents).map((t) => t.text)).toEqual([
      "預約成功",
      "日期",
      "12/14（一）",
      "廠區",
      "北廠",
      "自走車",
      "A-01",
      "備註",
      "早上 7 點到場",
    ]);
    expect(buttons(message.contents).map((b) => b.action)).toEqual([my, another]);
  });

  it("給了「取消預約」時，接在「同一段日期再預約一台」下面（上下排列）；沒給時只有前兩個", () => {
    const my = action("我的預約", "action=my-reservations");
    const cancel = action("取消預約", "action=cancel&reservation=1&lift=1&date=2026-12-14");

    const withCancel = bubbleOf(replies.reserved(reservation(1, 1, 7, "王小明"), lift(1, "A-01"), site(), my, another, cancel));
    const without = bubbleOf(replies.reserved(reservation(1, 1, 7, "王小明"), lift(1, "A-01"), site(), my, another));

    expect(withCancel.footer).toEqual(expect.objectContaining({ layout: "vertical" }));
    expect(withCancel.footer!.contents.map((c) => (c as FlexButton).action)).toEqual([my, another, cancel]);
    expect((withCancel.footer!.contents[2] as FlexButton).color).toBe(COLOR.danger);
    expect(buttons(without).map((b) => b.action)).toEqual([my, another]);
  });

  it.each([
    ["中文（3 bytes）", "北"],
    ["表情符號（4 bytes）", "🚧"],
  ])("最壞情況的預約收據：所有欄位都是最長值（%s）、附「取消預約」，大小和按鈕都在 LINE 上限內", (_, ch) => {
    const longSite = { ...site(ch.repeat(SITE_NAME_MAX_LENGTH)), id: 999_999 };
    const l = { ...lift(999_999_999, ch.repeat(64), ch.repeat(255)), siteId: longSite.id };
    const cancel = cancelAction(
      { id: 999_999_999, liftId: l.id, startDate: DATE, endDate: LONGEST_RANGE.to },
      `${longSite.name} ${l.code}`,
      "取消預約",
    );

    const longest = { ...reservation(999_999_999, l.id, 7, "王小明"), endDate: LONGEST_RANGE.to, activeRange: LONGEST_RANGE, note: ch.repeat(RESERVATION_NOTE_MAX_LENGTH) };
    const message = replies.reserved(longest, l, longSite, action("我的預約", "action=my-reservations"), bookAnotherAction(longest), cancel);

    expect(buttons(message.contents).map((b) => b.action.label)).toEqual(["我的預約", "同一段日期再預約一台", "取消預約"]);
    expect(jsonBytes(message.contents)).toBeLessThanOrEqual(LINE_LIMITS.bubbleBytes);
    expectWithinLimits(message);
  });

  it("沒有備註的預約收據不列備註", () => {
    const message = replies.reserved(reservation(1, 1, 7, "王小明"), lift(1, "A-01"), site(), action("我的預約"), another);

    expect(texts(message.contents).map((t) => t.text)).not.toContain("備註");
  });

  it("報修收據列出日期、廠區、自走車、故障描述", () => {
    const message = replies.repairReported("2026-12-13", lift(1, "A-01", "一號車"), site(), "煞車沒反應");

    expect(message.altText).toBe("報修已送出：北廠 A-01");
    expect(texts(message.contents).map((t) => t.text)).toEqual(
      expect.arrayContaining(["報修已送出", "12/13（日）", "北廠", "A-01", "故障描述", "煞車沒反應"]),
    );
  });

  it("沒有車號的車在收據上也用出廠序號稱呼", () => {
    const pending: Lift = { ...lift(2, "19827", "新車"), code: null };
    const message = replies.repairReported("2026-12-13", pending, site(), "煞車沒反應");

    expect(message.altText).toBe("報修已送出：北廠 19827");
    expect(texts(message.contents).map((t) => t.text)).toContain("19827");
    expect(JSON.stringify(message)).not.toContain("進場檢查中");
  });
});

describe("我的預約（Flex 輪播）與取消確認", () => {
  const item = (id: number, cancellable = true): MyReservation => ({
    reservation: reservation(id, 1, 7, "王小明", `2026-12-${String(13 + (id % 14)).padStart(2, "0")}`),
    lift: lift(1, "A-01", "一號車"),
    site: site(),
    cancellable,
    endableEarly: false,
  });
  const cancel = (i: MyReservation) => (i.cancellable ? action("取消", `action=cancel&reservation=${i.reservation.id}`) : undefined);

  it("一筆一張；可取消的附「取消」按鈕，當天的不附", () => {
    const [message] = replies.myReservations([item(1), item(2, false)], cancel);

    expect(message.type === "flex" && message.contents.type).toBe("carousel");
    const cards = (message as FlexMessage).contents as { contents: FlexBubble[] };
    expect(cards.contents.map((c) => buttons(c).map((b) => b.action.label))).toEqual([["取消"], []]);
  });

  it("超過 12 筆時分成幾組輪播，每組不超過 12 張，大小在 50 KB 內", () => {
    const messages = replies.myReservations(Array.from({ length: 14 }, (_, i) => item(i + 1)), cancel);

    expect(messages).toHaveLength(2);
    for (const m of messages) {
      const contents = (m as FlexMessage).contents as { contents: FlexBubble[] };
      expect(contents.contents.length).toBeLessThanOrEqual(LINE_LIMITS.carouselBubbles);
      expect(jsonBytes(contents)).toBeLessThanOrEqual(LINE_LIMITS.carouselBytes);
    }
  });

  it("分頁時：輪播之後附一則「第幾筆、共幾筆」，還有下一頁時附「下一頁」快速回覆；總共不超過 5 則訊息", () => {
    const next = action("下一頁", "action=my-reservations&page=2");
    const page = Array.from({ length: MY_RESERVATIONS_PAGE_SIZE }, (_, i) => item(i + 1));

    const first = replies.myReservations(page, cancel, { total: 50, from: 1, next });
    const last = replies.myReservations([item(49), item(50)], cancel, { total: 50, from: 49, next: null });

    expect(first).toHaveLength(LINE_LIMITS.messages);
    expect((first[0] as FlexMessage).altText).toBe("我的預約：共 50 筆");
    expect(first.at(-1)).toEqual(expect.objectContaining({ type: "text", text: "第 1–48 筆，共 50 筆。按下方的「下一頁」看後面的預約。" }));
    expect(first.at(-1)?.quickReply?.items.map((i) => i.action)).toEqual([next]);
    expect(last.at(-1)).toEqual({ type: "text", text: "第 49–50 筆，共 50 筆。" });
  });

  it("「確定取消？」卡片列出日期和自走車，附「確認」和「算了」兩個按鈕", () => {
    const confirm = action("確認", "action=cancel-confirm&reservation=1");
    const keep = action("算了", "action=cancel-keep");

    const message = replies.confirmCancel(item(1), confirm, keep);

    expect(message.altText).toBe("確定取消 12/14（一） 北廠 A-01 的預約？");
    expect(texts(message.contents).map((t) => t.text)).toEqual(expect.arrayContaining(["確定取消？", "北廠 A-01"]));
    expect(buttons(message.contents).map((b) => b.action)).toEqual([confirm, keep]);
  });
});

describe("推播（Flex 通知卡）", () => {
  const notified = { serialNumber: "19827", name: "一號車", siteName: "北廠" };

  it("改派寫出「原廠區 原序號 → 新廠區 新序號」，「新的車」寫車名", () => {
    const message = replies.reassigned({ from: DATE, to: DATE }, notified, { serialNumber: "20311", name: "南廠二號", siteName: "南廠" });

    expect(message.altText).toBe("管理者已改派你 12/14（一）的預約：北廠 19827 → 南廠 20311");
    expect(texts(message.contents).map((t) => t.text)).toEqual(expect.arrayContaining(["北廠 19827 → 南廠 20311", "新的車", "南廠二號"]));
  });

  it("帳號啟用有平台網址時附「開啟平台」按鈕，沒有時不附", () => {
    expect(buttons(replies.activated("https://lift.example.com/").contents).map((b) => b.action)).toEqual([
      { type: "uri", label: "開啟平台", uri: "https://lift.example.com/" },
    ]);
    expect(buttons(replies.activated(null).contents)).toEqual([]);
  });
});

describe("補登的通知（Flex，#202）", () => {
  const my = action("我的預約", "action=my-reservations");
  const a01 = { serialNumber: "19827", name: "一號車", siteName: "北廠" };

  it("寫明管理者已幫他預約，列出日期範圍和天數、廠區、出廠序號、備註，只附「我的預約」按鈕", () => {
    const message = replies.reservedByManager(RANGE, a01, "早上 7 點到場", my);

    expect(message.altText).toBe("管理者已幫你預約 12/14（一）–12/16（三），共 3 天：北廠 19827");
    expect(texts(message.contents).map((t) => t.text)).toEqual([
      "預約成功",
      "管理者已幫你預約",
      "日期",
      "12/14（一）–12/16（三），共 3 天",
      "廠區",
      "北廠",
      "自走車",
      "19827",
      "備註",
      "早上 7 點到場",
    ]);
    expect(buttons(message.contents).map((b) => b.action)).toEqual([my]);
  });

  it("只有一天時只寫那一天；沒有備註時不列備註", () => {
    const message = replies.reservedByManager({ from: DATE, to: DATE }, a01, "", my);

    expect(message.altText).toBe("管理者已幫你預約 12/14（一）：北廠 19827");
    const shown = texts(message.contents).map((t) => t.text);
    expect(shown).toContain("12/14（一）");
    expect(shown).not.toContain("備註");
  });
});

describe("替代文字（altText）", () => {
  it("每則 Flex 訊息都有可讀的替代文字，且在 1500 字內", () => {
    const l = lift(1, "A-01", "一號車");
    const my = action("我的預約");
    const flexMessages: LineMessage[] = [
      replies.liftCards(RANGE, [avail(l)], () => action("預約")),
      replies.repairPickLift([day(l)], {}, () => action("報修")),
      replies.reserved(reservation(1, 1, 7, "王小明"), l, site(), my, another),
      replies.reserved({ ...reservation(1, 1, 7, "王小明"), endDate: RANGE.to, activeRange: RANGE }, l, site(), my, another),
      replies.confirmEndEarly({ reservation: reservation(1, 1, 7, "王小明"), lift: l, site: site(), cancellable: false, endableEarly: true }, DATE, my, my),
      replies.repairReported(DATE, l, site(), "壞".repeat(500)),
      ...replies.myReservations(
        [{ reservation: reservation(1, 1, 7, "王小明"), lift: l, site: site(), cancellable: true, endableEarly: false }],
        () => action("取消"),
      ),
      replies.confirmCancel({ reservation: reservation(1, 1, 7, "王小明"), lift: l, site: site(), cancellable: true, endableEarly: false }, my, my),
      replies.cancelledByLift({ serialNumber: "19827", name: "一號車", siteName: "北廠" }, "maintenance", [DATE]),
      replies.reservedByManager({ from: DATE, to: DATE }, { serialNumber: "19827", name: "一號車", siteName: "北廠" }, "", my),
      replies.cancelledByManager({ from: DATE, to: DATE }, { serialNumber: "19827", name: "一號車", siteName: "北廠" }),
      replies.reassigned({ from: DATE, to: DATE }, { serialNumber: "19827", name: "一號車", siteName: "北廠" }, { serialNumber: "20311", name: "二號車", siteName: "北廠" }),
      replies.activated(null),
    ];

    for (const m of flexMessages) {
      expect(m.type).toBe("flex");
      const alt = (m as FlexMessage).altText;
      expect(alt.trim().length).toBeGreaterThan(0);
      expect([...alt].length).toBeLessThanOrEqual(LINE_LIMITS.altText);
    }
  });
});

describe("報修選車（Flex）", () => {
  it("一張泡泡列出全部的車，各附「報修」；維修中紅、已有人報修黃", () => {
    const days = Array.from({ length: 3 }, (_, i) => day({ ...lift(i + 1, `A-${i}`), status: i === 0 ? "maintenance" : "available" }));

    const message = replies.repairPickLift(days, { 2: 1 }, (d) => action("報修", `action=repair-lift&lift=${d.lift.id}`));

    const rows = rowsOf(message);
    expect(rows).toHaveLength(3);
    expect(texts(rows[0]).map((t) => [t.text, t.color])).toEqual(expect.arrayContaining([["維修中", COLOR.danger]]));
    expect(texts(rows[1]).map((t) => [t.text, t.color])).toEqual(expect.arrayContaining([["已有人報修", COLOR.warn]]));
    expect(rows.every((r) => buttons(r).length === 1)).toBe(true);
  });

  it.each([
    ["中文（3 bytes）", "北"],
    ["表情符號（4 bytes）", "🚧"],
  ])("最壞情況：30 台都在維修中又都有人報修、所有欄位都是最長值（%s），大小留一成餘量在 30 KB 內", (_, ch) => {
    const days = worstCaseDays(ch).map((d) => ({ ...d, lift: { ...d.lift, status: "maintenance" as const } }));

    const message = replies.repairPickLift(
      days,
      Object.fromEntries(days.map((d) => [d.lift.id, 1])),
      (d) => repairLiftAction(d.lift.id, listLiftLabel(d.site.name, d.lift.serialNumber)),
    );

    expect(rowsOf(message)).toHaveLength(30);
    expect(jsonBytes(message.contents)).toBeLessThanOrEqual(WORST_CASE_BUDGET);
    expectWithinLimits(message);
  });
});

/**
 * 列表列（選車卡片、報修選車）右邊按鈕的版面。LINE 手機版在按鈕欄太窄時把文字截成「…」（模擬器不會），
 * 見 issue #56：mega 泡泡的按鈕欄約 71px，「報修這台」放不下，只顯示「報…」；「預約」兩個字放得下。
 */
describe("列表列的按鈕版面（手機 LINE 不截斷）", () => {
  const longLift = (id: number) => lift(id, `JLG-1930ES-A-${"0".repeat(60)}${id}`, "我是一台自走車".repeat(30));
  const longSite = site("第一工區北棟地下二樓停車場北棟地下二樓");

  const cases: [string, () => FlexMessage][] = [
    [
      "報修選車卡片",
      () =>
        replies.repairPickLift(
          [day(longLift(1), "available", null, longSite), day({ ...longLift(2), status: "maintenance" }, "maintenance", null, longSite)],
          { 1: 1, 2: 1 },
          (d) => repairLiftAction(d.lift.id, listLiftLabel(d.site.name, d.lift.serialNumber)),
        ),
    ],
    [
      "預約選車卡片",
      () =>
        replies.liftCards(
          RANGE,
          [avail(longLift(1), 1, longSite), avail(longLift(2), 0, longSite)],
          (l) => bookAction(l.lift.id, listLiftLabel(l.site.name, l.lift.serialNumber), RANGE),
        ),
    ],
  ];

  it.each(cases)("%s：每列的按鈕文字最多 2 個字（按鈕欄只放得下 2 個字，多了手機 LINE 會截成「…」）", (_, build) => {
    const labels = buttons(build().contents).map((b) => b.action.label);
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect([...label].length).toBeLessThanOrEqual(LIST_BUTTON_LABEL_MAX);
    }
  });

  it.each(cases)("%s：車名、說明再長，每列仍是左 4、中 4、按鈕 3 的比例（按鈕欄寬度固定），左邊的文字換行", (_, build) => {
    for (const row of rowsOf(build())) {
      const [left, middle, right] = (row as FlexBox).contents;
      expect([left, middle, right].map((c) => (c as FlexBox | FlexButton).flex)).toEqual([4, 4, 3]);
      expect(right.type).toBe("button");
      expect(texts(left).every((t) => t.wrap === true)).toBe(true);
    }
  });

  it("報修按鈕的文字是「報修」，displayText 仍帶出是哪一台", () => {
    expect(repairLiftAction(1, "北廠 A-01")).toMatchObject({ label: "報修", displayText: "報修 北廠 A-01" });
  });
});

describe("選車卡片上面的提醒", () => {
  const held = (n: number, siteName = "北廠", code = "A-01") =>
    Array.from({ length: n }, (_, i) => ({
      item: { reservation: reservation(i + 1, 1, 7, "王小明"), lift: lift(1, code), site: site(siteName), cancellable: true, endableEarly: false },
      dates: ["2026-12-14", "2026-12-15"],
    }));

  it(`最多列 ${RESERVED_REMINDER_MAX} 筆，其餘寫出總共幾筆`, () => {
    expect(replies.alreadyReservedReminder(held(2))).toEqual({
      type: "text",
      text: "提醒：你在 12/14（一）–12/15（二）已經預約了 北廠 A-01、12/14（一）–12/15（二）已經預約了 北廠 A-01。",
    });
    const many = replies.alreadyReservedReminder(held(RESERVED_REMINDER_MAX + 3));
    expect(many.type === "text" && many.text.split("已經預約了").length - 1).toBe(RESERVED_REMINDER_MAX);
    expect(many.type === "text" && many.text.endsWith(`，等 ${RESERVED_REMINDER_MAX + 3} 筆預約。`)).toBe(true);
  });

  it("預約很多、廠區名稱和車號都是最長值時，文字仍然在 LINE 的 5000 字內", () => {
    const message = replies.alreadyReservedReminder(held(200, "北".repeat(SITE_NAME_MAX_LENGTH), "🚧".repeat(64)));

    expect(message.type === "text" && [...message.text].length).toBeLessThanOrEqual(5000);
  });
});
