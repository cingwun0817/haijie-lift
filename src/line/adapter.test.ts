import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryStore } from "@/reservation/memory-store";
import { createReservationRules, type ReservationRules } from "@/reservation/rules";
import { formatReservationText } from "@/reservation/reservation-text";
import type { Store } from "@/reservation/store";
import type { CommandContext } from "@/reservation/types";
import { createLineAdapter, type LineAdapter } from "./adapter";
import { createRecordingLineClient, type FlexButton, type FlexMessage, type FlexText, type LineMessage, type RecordingLineClient } from "./client";
import type { WebhookEvent } from "./events";
import { signBody } from "./signature";
import { testSerialNumber } from "@/reservation/test-serial";

const SECRET = "test-channel-secret";
const now = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

let store: Store;
let rules: ReservationRules;
let client: RecordingLineClient;
let line: LineAdapter;
let tokens = 0;

beforeEach(() => {
  store = createMemoryStore();
  rules = createReservationRules(store);
  client = createRecordingLineClient();
  line = createLineAdapter({ rules, client, channelSecret: SECRET, now: () => now });
});

/** 以正確的簽章送出一組 webhook 事件，回傳 HTTP 狀態碼 */
async function send(...events: WebhookEvent[]) {
  const body = JSON.stringify({ destination: "Ubot", events });
  return (await line.handleWebhook(body, signBody(body, SECRET))).status;
}

const source = (userId: string) => ({ type: "user" as const, userId });
const base = (userId: string) => ({
  replyToken: `token-${++tokens}`,
  source: source(userId),
  timestamp: now.getTime(),
  mode: "active" as const,
  webhookEventId: `ev-${tokens}`,
  deliveryContext: { isRedelivery: false },
});
const follow = (userId: string): WebhookEvent => ({ type: "follow", ...base(userId) });
const unfollow = (userId: string): WebhookEvent => {
  const { replyToken: _, ...rest } = base(userId);
  return { type: "unfollow", ...rest };
};
const text = (userId: string, t: string): WebhookEvent => ({
  type: "message",
  ...base(userId),
  message: { type: "text", id: `m-${tokens}`, text: t },
});
const sticker = (userId: string): WebhookEvent => ({
  type: "message",
  ...base(userId),
  message: { type: "sticker", id: `m-${tokens}` },
});
const postback = (userId: string, data: string, date?: string): WebhookEvent => ({
  type: "postback",
  ...base(userId),
  postback: { data, ...(date ? { params: { date } } : {}) },
});
const menu = (userId: string, action: string, date?: string): WebhookEvent => ({
  type: "postback",
  ...base(userId),
  postback: { data: `action=${action}`, ...(date ? { params: { date } } : {}) },
});

/** 選工種的按鈕：action=trade，label 是工種名稱 */
function tradeButton(label: string): { data: string } {
  const value = { 隔間組裝: "partition", 方管: "square_tube", 灌漿: "grouting", 批土: "putty", 工務: "public_works" }[label];
  return { data: `action=trade&trade=${value}` };
}

/** 首次加入：依序回覆名字、電話，再按工種按鈕 */
async function join(userId: string, name: string, phone = "0912345678") {
  await send(text(userId, name));
  await send(text(userId, phone));
  await send(postback(userId, tradeButton("隔間組裝").data));
}

/** 最後一則回覆的文字；Flex 訊息是替代文字加上卡片裡的所有文字 */
function lastReplyText(): string {
  const replies = client.sent.filter((s) => s.kind === "reply");
  const last = replies.at(-1);
  if (!last) throw new Error("沒有回覆");
  return messagesText(last.messages);
}

function messagesText(messages: LineMessage[]): string {
  return messages
    .map((m) =>
      m.type === "text"
        ? m.text
        : [m.altText, ...flatten(m.contents).flatMap((p) => (p.type === "text" ? [p.text] : []))].join("\n"),
    )
    .join("\n");
}

/** 最後一則回覆的快速回覆按鈕（只有最後一則訊息上的會顯示） */
function quickReplies() {
  return (lastReply().at(-1)?.quickReply?.items ?? []).map((item) => item.action);
}

describe("webhook 簽章", () => {
  it("簽章錯誤的請求會被拒絕，也不處理事件", async () => {
    const body = JSON.stringify({ destination: "Ubot", events: [text("U1", "王小明")] });

    expect((await line.handleWebhook(body, signBody(body, "wrong-secret"))).status).toBe(401);
    expect((await line.handleWebhook(body, null)).status).toBe(401);
    expect((await line.handleWebhook(`${body} `, signBody(body, SECRET))).status).toBe(401);

    expect(client.sent).toEqual([]);
    expect(await rules.queries.listUsers()).toEqual([]);
  });

  it("沒有設定 Channel secret 時一律拒絕（回應 503），不能用空字串簽章冒充", async () => {
    const unconfigured = createLineAdapter({ rules, client, channelSecret: "", now: () => now });
    const body = JSON.stringify({ destination: "Ubot", events: [text("U1", "王小明")] });

    expect((await unconfigured.handleWebhook(body, signBody(body, ""))).status).toBe(503);
    expect(await rules.queries.listUsers()).toEqual([]);
  });

  it("簽章正確但內容不是合法的 JSON 時回應 400", async () => {
    const body = "not json";
    expect((await line.handleWebhook(body, signBody(body, SECRET))).status).toBe(400);
  });

  it("簽章正確時回應 200（包括 LINE 後台的驗證請求：沒有事件）", async () => {
    expect(await send()).toBe(200);
  });

  it("回覆失敗（例如 LINE API 回應 500 或逾時）時記錄錯誤，仍回應 200，避免 LINE 重送；同一批的其他事件照樣處理", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    let replies = 0;
    const failing = createLineAdapter({
      rules,
      client: {
        // 第一次回覆失敗，之後的照常送出
        async reply(replyToken, messages) {
          if (++replies === 1) throw new Error("LINE API reply 失敗：HTTP 500");
          await client.reply(replyToken, messages);
        },
        push: client.push,
      },
      channelSecret: SECRET,
      now: () => now,
    });
    const body = JSON.stringify({ destination: "Ubot", events: [follow("U1"), follow("U2")] });

    expect((await failing.handleWebhook(body, signBody(body, SECRET))).status).toBe(200);

    expect(errors).toHaveBeenCalledWith("[line] 處理事件失敗", "follow", expect.objectContaining({ message: "LINE API reply 失敗：HTTP 500" }));
    expect(client.sent).toEqual([expect.objectContaining({ kind: "reply" })]);
    errors.mockRestore();
  });
});

describe("首次加入", () => {
  it("加好友時，官方帳號請他回覆名字", async () => {
    await send(follow("U1"));

    expect(client.sent).toEqual([
      { kind: "reply", replyToken: expect.any(String), messages: [{ type: "text", text: expect.stringContaining("請回覆你的名字") }] },
    ]);
    expect(await rules.queries.listUsers()).toEqual([]);
  });

  it("依序詢問名字 → 電話 → 工種，全部完成後才建立待啟用的使用者，並回覆「已送出，等管理者啟用」", async () => {
    await send(follow("U1"));

    await send(text("U1", "  王小明  "));
    expect(lastReplyText()).toContain("王小明");
    expect(lastReplyText()).toContain("請回覆你的手機或電話號碼");
    expect(await rules.queries.listUsers()).toEqual([]);

    await send(text("U1", "0912-345-678"));
    expect(lastReplyText()).toContain("請選擇你的工種");
    expect(await rules.queries.listUsers()).toEqual([]);

    await send(postback("U1", tradeButton("方管").data));
    expect(await rules.queries.listUsers()).toEqual([
      expect.objectContaining({ lineUserId: "U1", name: "王小明", phone: "0912345678", trade: "square_tube", status: "pending" }),
    ]);
    expect(lastReplyText()).toContain("已送出，等管理者啟用");
    expect(lastReplyText()).toContain("0912345678");
    expect(lastReplyText()).toContain("方管");
    expect(await rules.queries.findRegistrationDraft("U1")).toBeNull();
  });

  it("工種用按鈕選：五個按鈕依序是隔間組裝、方管、灌漿、批土、工務，按下時以工種名稱顯示在聊天室", async () => {
    await send(text("U1", "王小明"));
    await send(text("U1", "0912345678"));

    expect(quickReplies()).toEqual(
      ["隔間組裝", "方管", "灌漿", "批土", "工務"].map((label) =>
        expect.objectContaining({ type: "postback", label, displayText: label, data: expect.stringContaining("action=trade") }),
      ),
    );
  });

  it("選了最後一個按鈕「工務」，使用者的工種存成工務", async () => {
    await send(text("U1", "王小明"));
    await send(text("U1", "0912345678"));

    await send(postback("U1", tradeButton("工務").data));

    expect(await rules.queries.listUsers()).toEqual([
      expect.objectContaining({ lineUserId: "U1", trade: "public_works", status: "pending" }),
    ]);
    expect(lastReplyText()).toContain("工務");
  });

  it("直接打出工種名稱也可以；打其他文字時，請他按按鈕選", async () => {
    await send(text("U1", "王小明"));
    await send(text("U1", "0912345678"));

    await send(text("U1", "水電"));
    expect(lastReplyText()).toContain("請按下方的按鈕選擇你的工種");
    expect(quickReplies()).toHaveLength(5);
    expect(await rules.queries.listUsers()).toEqual([]);

    await send(text("U1", " 批土 "));
    expect(await rules.queries.listUsers()).toEqual([expect.objectContaining({ trade: "putty" })]);
  });

  it("電話格式不對時說明原因，請他重新回覆電話", async () => {
    await send(text("U1", "王小明"));

    await send(text("U1", "我沒有電話"));

    expect(lastReplyText()).toContain("電話格式不正確");
    expect(lastReplyText()).toContain("請回覆你的手機或電話號碼");
    expect(await rules.queries.findRegistrationDraft("U1")).toEqual(expect.objectContaining({ phone: null }));

    await send(text("U1", "0912345678"));
    expect(lastReplyText()).toContain("請選擇你的工種");
  });

  it("還沒填完就按工種按鈕或點選單，會請他繼續填目前這一項", async () => {
    await send(menu("U1", "reserve"));
    expect(lastReplyText()).toContain("請回覆你的名字");

    await send(text("U1", "王小明"));
    await send(postback("U1", tradeButton("灌漿").data));
    expect(lastReplyText()).toContain("請回覆你的手機或電話號碼");
    await send(menu("U1", "my-reservations"));
    expect(lastReplyText()).toContain("請回覆你的手機或電話號碼");

    expect(await rules.queries.listUsers()).toEqual([]);
  });

  it("填到一半封鎖後重新加好友，接著填下一項", async () => {
    await send(text("U1", "王小明"));
    await send(text("U1", "0912345678"));

    await send(unfollow("U1"));
    await send(follow("U1"));

    expect(lastReplyText()).toContain("還沒填完");
    expect(lastReplyText()).toContain("請選擇你的工種");
  });

  it("回覆的訊息使用同一個事件的 reply token，不使用推播", async () => {
    const event = text("U1", "王小明");
    await send(event);

    expect(client.sent).toEqual([
      { kind: "reply", replyToken: (event as { replyToken: string }).replyToken, messages: expect.any(Array) },
    ]);
  });

  it("還沒有名字時傳貼圖或空白，會再請他用文字回覆名字", async () => {
    await send(sticker("U1"));
    expect(lastReplyText()).toContain("請回覆你的名字");

    await send(text("U1", "   "));
    expect(lastReplyText()).toContain("請回覆你的名字");

    expect(await rules.queries.findRegistrationDraft("U1")).toBeNull();
  });

  it("名字太長時說明原因，不存名字", async () => {
    await send(text("U1", "名".repeat(51)));

    expect(lastReplyText()).toContain("名字最多 50 個字");
    expect(await rules.queries.findRegistrationDraft("U1")).toBeNull();
  });

  it("加入完成後再傳文字，不會改資料也不會重複建立", async () => {
    await join("U1", "王小明");
    await send(text("U1", "請問什麼時候可以用"));

    expect(await rules.queries.listUsers()).toEqual([expect.objectContaining({ name: "王小明" })]);
    expect(lastReplyText()).toContain("等管理者啟用");
  });

  it("還沒留名字就點選單，會請他先回覆名字", async () => {
    await send(menu("U1", "reserve"));

    expect(lastReplyText()).toContain("請回覆你的名字");
  });
});

describe("缺電話或工種的既有使用者", () => {
  /** 電話和工種出現之前就加入的使用者 */
  async function legacyUser(lineUserId: string, status: "pending" | "active" | "disabled" = "active") {
    return store.users.insert({ lineUserId, name: "老鳥", status, role: "user", note: "", createdAt: now });
  }

  it.each([
    ["預約自走車", "reserve"],
    ["我的預約", "my-reservations"],
  ])("點「%s」時先引導補填電話，不會進入功能", async (_, action) => {
    await createLift("A-01", "一號車");
    await legacyUser("U1");

    await send(menu("U1", action));

    expect(lastReply()).toEqual([{ type: "text", text: expect.stringContaining("使用前請先補填你的電話") }]);
  });

  it("回覆電話後引導選工種；選好後說明資料已補齊，可以繼續使用", async () => {
    const user = await legacyUser("U1");
    await send(menu("U1", "reserve"));

    await send(text("U1", "0912 345 678"));
    expect(lastReplyText()).toContain("使用前請先補填你的工種");
    expect(quickReplies().map((q) => (q as { label: string }).label)).toEqual(["隔間組裝", "方管", "灌漿", "批土", "工務"]);

    await send(postback("U1", tradeButton("灌漿").data));
    expect(lastReplyText()).toContain("資料已補齊");
    expect(await rules.queries.findUser(user.id)).toEqual(
      expect.objectContaining({ phone: "0912345678", trade: "grouting", status: "active" }),
    );

    await send(menu("U1", "reserve"));
    expect(quickReplies()).toEqual([expect.objectContaining({ type: "datetimepicker" }), GIVE_UP]);
  });

  it("補填的電話格式不對時說明原因，請他重新回覆", async () => {
    const user = await legacyUser("U1");

    await send(text("U1", "123"));

    expect(lastReplyText()).toContain("電話格式不正確");
    expect(await rules.queries.findUser(user.id)).toEqual(expect.objectContaining({ phone: null }));
  });

  it("只缺工種時，點選單直接引導選工種；打出工種名稱也可以", async () => {
    const user = await legacyUser("U1");
    await rules.commands.fillProfile({ actor: { type: "user", userId: user.id }, now }, { phone: "0912345678" });

    await send(menu("U1", "my-reservations"));
    expect(lastReplyText()).toContain("使用前請先補填你的工種");

    await send(text("U1", "隔間組裝"));
    expect(await rules.queries.findUser(user.id)).toEqual(expect.objectContaining({ trade: "partition" }));
  });

  it("只缺工種時可以選「工務」，工種存成工務", async () => {
    const user = await legacyUser("U1");
    await rules.commands.fillProfile({ actor: { type: "user", userId: user.id }, now }, { phone: "0912345678" });

    await send(menu("U1", "reserve"));
    await send(postback("U1", tradeButton("工務").data));

    expect(lastReplyText()).toContain("資料已補齊");
    expect(await rules.queries.findUser(user.id)).toEqual(expect.objectContaining({ trade: "public_works" }));
  });

  it("待啟用的使用者補齊後，提醒他還在等管理者啟用", async () => {
    await legacyUser("U1", "pending");

    await send(menu("U1", "reserve"));
    expect(lastReplyText()).toContain("使用前請先補填你的電話");
    await send(text("U1", "0912345678"));
    await send(postback("U1", tradeButton("批土").data));

    expect(lastReplyText()).toContain("資料已補齊");
    expect(lastReplyText()).toContain("等管理者啟用");
    await send(menu("U1", "reserve"));
    expect(lastReplyText()).toContain("尚未啟用");
  });

  it("已停用的使用者不會被引導補填", async () => {
    await legacyUser("U1", "disabled");

    await send(menu("U1", "reserve"));

    expect(lastReplyText()).toContain("已停用");
  });

  it("重新加好友時，歡迎回來並引導補填", async () => {
    await legacyUser("U1");

    await send(follow("U1"));

    expect(lastReplyText()).toContain("歡迎回來，老鳥");
    expect(lastReplyText()).toContain("使用前請先補填你的電話");
  });

  it("資料齊全後再按舊的工種按鈕，說明工種已經填過，不會修改", async () => {
    await activeUser("U1", "王小明");

    await send(postback("U1", tradeButton("批土").data));

    expect(lastReplyText()).toContain("工種已經填過了");
    expect(await rules.queries.findUserByLineUserId("U1")).toEqual(expect.objectContaining({ trade: "partition" }));
  });
});

describe("待啟用的使用者", () => {
  it.each([
    ["預約自走車（含日期選擇器的日期）", "reserve", "2026-12-14"],
    ["預約自走車", "reserve", undefined],
    ["我的預約", "my-reservations", undefined],
    ["報修", "repair", undefined],
    ["不認得的選單", "unknown", undefined],
  ])("點「%s」時回覆「尚未啟用」", async (_, action, date) => {
    await join("U1", "王小明");

    await send(menu("U1", action, date));

    expect(lastReplyText()).toContain("尚未啟用");
  });
});

describe("啟用通知", () => {
  it("管理者啟用後，推播「你現在可以預約了」給他本人", async () => {
    await join("U1", "王小明");
    await join("U2", "李小華");
    const user = await rules.queries.findUserByLineUserId("U1");
    const result = await rules.commands.activateUser(admin, user!.id);
    if (!result.ok) throw new Error("setup failed");

    await line.deliverNotifications(result.notifications);

    const pushes = client.sent.filter((s) => s.kind === "push");
    expect(pushes).toEqual([
      { kind: "push", to: "U1", messages: [expect.objectContaining({ type: "flex", altText: expect.stringContaining("你現在可以預約了") })] },
    ]);
  });

  it("啟用推播附上平台連結", async () => {
    const withUrl = createLineAdapter({ rules, client, channelSecret: SECRET, now: () => now, platformUrl: "https://lift.example.com/" });
    await join("U1", "王小明");
    const user = await rules.queries.findUserByLineUserId("U1");
    const result = await rules.commands.activateUser(admin, user!.id);
    if (!result.ok) throw new Error("setup failed");

    await withUrl.deliverNotifications(result.notifications);

    const push = client.sent.find((s) => s.kind === "push");
    expect(push?.messages).toHaveLength(1);
    const [card] = bubbles(push!.messages);
    expect(card.texts).toEqual(expect.arrayContaining(["帳號已啟用", "你現在可以預約了！"]));
    expect(card.buttons).toEqual([{ type: "uri", label: "開啟平台", uri: "https://lift.example.com/" }]);
  });

  it("沒有設定平台網址時，啟用推播不附連結", async () => {
    await join("U1", "王小明");
    const user = await rules.queries.findUserByLineUserId("U1");
    const result = await rules.commands.activateUser(admin, user!.id);
    if (!result.ok) throw new Error("setup failed");

    await line.deliverNotifications(result.notifications);

    const push = client.sent.find((s) => s.kind === "push");
    expect(push?.messages).toEqual([expect.objectContaining({ type: "flex" })]);
    expect(bubbles(push!.messages)[0].buttons).toEqual([]);
    expect(JSON.stringify(push!.messages)).not.toContain("http");
  });

  it("推播失敗時不丟出錯誤，回報失敗的通知", async () => {
    await join("U1", "王小明");
    const user = await rules.queries.findUserByLineUserId("U1");
    const failing = createLineAdapter({
      rules,
      client: {
        reply: async () => {},
        push: async () => {
          throw new Error("LINE API 500");
        },
      },
      channelSecret: SECRET,
      now: () => now,
    });

    const report = await failing.deliverNotifications([{ userId: user!.id, kind: "user.activated" }]);

    expect(report).toMatchObject({ delivered: 0, failed: 1 });
  });

  it("啟用後點選單，不再回覆「尚未啟用」", async () => {
    await join("U1", "王小明");
    const user = await rules.queries.findUserByLineUserId("U1");
    await rules.commands.activateUser(admin, user!.id);

    await send(menu("U1", "my-reservations"));

    expect(lastReplyText()).not.toContain("尚未啟用");
  });
});

describe("封鎖後重新加好友", () => {
  it("依 LINE user ID 接回原本的使用者，不重複建立，也不再要求名字", async () => {
    await join("U1", "王小明");
    const user = await rules.queries.findUserByLineUserId("U1");
    await rules.commands.activateUser(admin, user!.id);

    await send(unfollow("U1"));
    await send(follow("U1"));

    expect(await rules.queries.listUsers()).toEqual([expect.objectContaining({ id: user!.id, status: "active" })]);
    expect(lastReplyText()).toContain("歡迎回來");
    expect(lastReplyText()).toContain("王小明");
    expect(lastReplyText()).not.toContain("請回覆你的名字");
  });

  it("封鎖時不回覆任何訊息", async () => {
    await join("U1", "王小明");
    const before = client.sent.length;

    await send(unfollow("U1"));

    expect(client.sent).toHaveLength(before);
  });

  it("待啟用期間重新加好友，提醒他還在等管理者啟用", async () => {
    await join("U1", "王小明");

    await send(follow("U1"));

    expect(lastReplyText()).toContain("等管理者啟用");
    expect(await rules.queries.listUsers()).toHaveLength(1);
  });
});


/** 最後一則回覆的所有訊息 */
function lastReply(): LineMessage[] {
  const last = client.sent.filter((s) => s.kind === "reply").at(-1);
  if (!last) throw new Error("沒有回覆");
  return last.messages;
}

/** Flex 訊息裡所有的文字和按鈕，依出現順序 */
function flatten(node: unknown): (FlexText | FlexButton)[] {
  if (!node || typeof node !== "object") return [];
  const n = node as { type?: string; contents?: unknown; header?: unknown; body?: unknown; footer?: unknown };
  if (n.type === "text" && "text" in n) return [n as FlexText];
  if (n.type === "button") return [n as FlexButton];
  return [n.header, n.body, n.footer, ...(Array.isArray(n.contents) ? n.contents : [n.contents])].flatMap(flatten);
}

/** 一張泡泡列出很多台車時（選車卡片、報修選車），每台車一列的文字和按鈕 */
function rows(messages: LineMessage[]) {
  const [message] = messages.filter((m): m is FlexMessage => m.type === "flex");
  if (!message || message.contents.type !== "bubble") throw new Error("不是一張泡泡");
  return (message.contents.body?.contents ?? []).map((row) => {
    const parts = flatten(row);
    return {
      texts: parts.filter((p): p is FlexText => p.type === "text").map((t) => t.text),
      buttons: parts.filter((p): p is FlexButton => p.type === "button").map((b) => b.action),
    };
  });
}

/** Flex 訊息裡的卡片（bubble），列出每張卡片上的文字和按鈕 */
function bubbles(messages: LineMessage[]) {
  return messages
    .filter((m): m is FlexMessage => m.type === "flex")
    .flatMap((m) => (m.contents.type === "carousel" ? m.contents.contents : [m.contents]))
    .map((bubble) => {
      const parts = flatten(bubble);
      return {
        texts: parts.filter((p): p is FlexText => p.type === "text").map((t) => t.text),
        buttons: parts.filter((p): p is FlexButton => p.type === "button").map((b) => b.action),
      };
    });
}

async function activeUser(lineUserId: string, name: string) {
  await join(lineUserId, name);
  const user = await rules.queries.findUserByLineUserId(lineUserId);
  await rules.commands.activateUser(admin, user!.id);
  return user!;
}

/** 測試用的廠區：第一次用到某個名稱時建立 */
async function site(name = "北廠") {
  const existing = (await rules.queries.listSites()).find((s) => s.name === name);
  if (existing) return existing;
  const result = await rules.commands.createSite(admin, { name });
  if (!result.ok) throw new Error("setup failed");
  return result.value;
}

/**
 * code 是 null 時是進場檢查中（還沒有車號）的車。出廠序號沒有給時是「SN-車號」（沒有車號時是不重複的測試序號），
 * 聊天室的訊息用出廠序號稱呼車子，期望的文字看得出用的是序號還是車號
 */
async function createLift(code: string | null, name: string, siteName = "北廠", serialNumber = code === null ? testSerialNumber() : `SN-${code}`) {
  const result = await rules.commands.createLift(admin, { siteId: (await site(siteName)).id, serialNumber, code: code ?? "", name, note: "" });
  if (!result.ok) throw new Error("setup failed");
  return result.value;
}

/** 選好開始日和結束日（省略時同一天）後，按廠區按鈕：送出和按鈕相同的 postback */
async function pickSite(lineUserId: string, date: string, siteName = "北廠", end = date) {
  await send(postback(lineUserId, "action=reserve", date));
  const [endPicker] = quickReplies();
  if (!endPicker || endPicker.type !== "datetimepicker") throw new Error("沒有選結束日的日期選擇器");
  await send(postback(lineUserId, endPicker.data, end));
  const { id } = await site(siteName);
  const button = quickReplies().find((b) => b.type === "postback" && new URLSearchParams(b.data).get("site") === String(id));
  if (!button || button.type !== "postback") throw new Error(`找不到廠區按鈕：${siteName}`);
  await send(postback(lineUserId, button.data));
}

/** 問「要加備註嗎？」時的「不用備註」按鈕 */
function skipNoteButton(): { data: string } {
  const button = quickReplies().find((b) => b.type === "postback" && b.data.includes("action=book-no-note"));
  if (!button || button.type !== "postback") throw new Error("找不到「不用備註」按鈕");
  return button;
}

/** 預約流程各步驟的「算了」按鈕：放棄這次預約 */
const GIVE_UP = { type: "postback", label: "算了", data: "action=reserve-give-up", displayText: "算了" };

describe("預約自走車", () => {
  it("點「預約自走車」時，回覆一個日期選擇器，開始日只能選今天到 30 天後", async () => {
    await activeUser("U1", "王小明");

    await send(menu("U1", "reserve"));

    expect(lastReply()).toHaveLength(1);
    expect(quickReplies()).toEqual([
      {
        type: "datetimepicker",
        label: "選擇日期",
        data: "action=reserve",
        mode: "date",
        initial: "2026-12-13",
        min: "2026-12-13",
        max: "2027-01-12",
      },
      GIVE_UP,
    ]);
  });

  it("選好開始日後，回覆選結束日的日期選擇器：範圍是開始日到開始日 + 13 天", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");

    await send(menu("U1", "reserve", "2027-01-12"));

    expect(lastReply()).toHaveLength(1);
    expect(lastReplyText()).toContain("開始日：1/12（二）");
    expect(lastReplyText()).toContain("請選擇結束日");
    expect(quickReplies()).toEqual([
      {
        type: "datetimepicker",
        label: expect.any(String),
        data: "action=reserve-end&start=2027-01-12",
        mode: "date",
        initial: "2027-01-12",
        min: "2027-01-12",
        max: "2027-01-25",
      },
      GIVE_UP,
    ]);
  });

  it("日期選擇器的範圍以台灣時間的今天計算", async () => {
    const midnight = new Date("2026-12-13T16:00:00Z"); // 台灣 12/14 00:00
    line = createLineAdapter({ rules, client, channelSecret: SECRET, now: () => midnight });
    await activeUser("U1", "王小明");

    await send(menu("U1", "reserve"));

    expect(quickReplies()[0]).toEqual(
      expect.objectContaining({ initial: "2026-12-14", min: "2026-12-14", max: "2027-01-13" }),
    );
  });

  it("選好結束日後，請他選廠區：列出有自走車的廠區，依名稱排序，附上整段都可以預約的台數", async () => {
    const north = await createLift("A-01", "一號車", "北廠");
    await createLift("A-02", "二號車", "北廠");
    await createLift("A-01", "南廠一號", "南廠", "SN-S-A-01");
    await site("空廠區"); // 沒有自走車的廠區不列出
    const hua = await activeUser("U2", "李小華");
    await activeUser("U1", "王小明");
    // 北廠 A-01 只有中間一天被預約，整段就不能預約
    await rules.commands.reserve({ actor: { type: "user", userId: hua.id }, now }, { liftId: north.id, startDate: "2026-12-15", endDate: "2026-12-15" });

    await send(postback("U1", "action=reserve-end&start=2026-12-14", "2026-12-16"));

    expect(lastReplyText()).toContain("12/14（一）–12/16（三），共 3 天：請選擇廠區");
    expect(quickReplies()).toEqual([
      expect.objectContaining({ type: "postback", label: "北廠（1 台可預約）", data: `action=site&site=${(await site("北廠")).id}&start=2026-12-14&end=2026-12-16` }),
      expect.objectContaining({ type: "postback", label: "南廠（1 台可預約）", data: `action=site&site=${(await site("南廠")).id}&start=2026-12-14&end=2026-12-16` }),
      GIVE_UP,
    ]);
    expect(client.sent.some((s) => s.kind === "push")).toBe(false);
  });

  it("自己在範圍裡已經有預約時，照常請他選廠區，選好廠區後照常列出車，上面提醒已經預約的日期和車", async () => {
    const a01 = await createLift("A-01", "一號車");
    await createLift("A-02", "二號車");
    const u1 = await activeUser("U1", "王小明");
    await rules.commands.reserve({ actor: { type: "user", userId: u1.id }, now }, { liftId: a01.id, startDate: "2026-12-15", endDate: "2026-12-16" });

    await send(postback("U1", "action=reserve-end&start=2026-12-14", "2026-12-20"));
    expect(quickReplies()).toEqual([expect.objectContaining({ type: "postback", label: "北廠（1 台可預約）" }), GIVE_UP]);

    await send(postback("U1", `action=site&site=${(await site()).id}&start=2026-12-14&end=2026-12-20`));

    expect(lastReply().map((m) => m.type)).toEqual(["text", "flex"]);
    expect(messagesText(lastReply().slice(0, 1))).toBe("提醒：你在 12/15（二）–12/16（三）已經預約了 北廠 SN-A-01。");
    expect(rows(lastReply()).map((r) => r.texts[0])).toEqual(["北廠 SN-A-02"]);
  });

  it("自己在範圍裡沒有預約時，選車卡片上面沒有提醒", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");

    await pickSite("U1", "2026-12-14");

    expect(lastReply().map((m) => m.type)).toEqual(["flex"]);
  });

  it("在聊天室可以在重疊的日期預約第二台車：兩筆都成立", async () => {
    await createLift("A-01", "一號車");
    await createLift("A-02", "二號車");
    const u1 = await activeUser("U1", "王小明");
    for (const [start, end] of [["2026-12-14", "2026-12-16"], ["2026-12-16", "2026-12-18"]]) {
      await pickSite("U1", start, "北廠", end);
      const [book] = rows(lastReply())[0].buttons;
      await send(postback("U1", (book as { data: string }).data));
      await send(postback("U1", skipNoteButton().data));
      expect(lastReplyText()).toContain("預約成功");
    }

    const mine = await rules.queries.myReservations(u1.id, now);
    expect(mine.map((m) => [m.lift.code, m.reservation.startDate, m.reservation.endDate])).toEqual([
      ["A-01", "2026-12-14", "2026-12-16"],
      ["A-02", "2026-12-16", "2026-12-18"],
    ]);
  });

  it("結束日不在範圍裡時（早於開始日或超過 14 天），說明原因並重新給選結束日的日期選擇器", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");

    await send(postback("U1", "action=reserve-end&start=2026-12-14", "2026-12-28"));

    expect(lastReplyText()).toContain("一次最多預約 14 天，請重新選擇結束日");
    expect(quickReplies()).toEqual([
      expect.objectContaining({ type: "datetimepicker", data: "action=reserve-end&start=2026-12-14", min: "2026-12-14", max: "2026-12-27" }),
      GIVE_UP,
    ]);

    await send(postback("U1", "action=reserve-end&start=2026-12-14", "2026-12-13"));
    expect(lastReplyText()).toContain("結束日不能早於開始日");
  });

  it("廠區的車那天都被預約了，仍然列出，標示已無空車", async () => {
    const a01 = await createLift("A-01", "一號車");
    const hua = await activeUser("U2", "李小華");
    await activeUser("U1", "王小明");
    await rules.commands.reserve({ actor: { type: "user", userId: hua.id }, now }, { liftId: a01.id, startDate: "2026-12-14" , endDate: "2026-12-14" });

    await send(postback("U1", "action=reserve-end&start=2026-12-14", "2026-12-14"));

    expect(quickReplies()).toEqual([expect.objectContaining({ label: "北廠（已無空車）" }), GIVE_UP]);
  });

  it("選好廠區後，選車卡片只列這個廠區整段都可以預約的車；有待處理報修的車標示「已有人報修」、仍可預約", async () => {
    const a01 = await createLift("A-01", "一號車");
    const b01 = await createLift("B-01", "二號車");
    const c01 = await createLift("C-01", "三號車");
    const d01 = await createLift("D-01", "四號車");
    await createLift("E-01", "五號車");
    await createLift("A-01", "南廠一號", "南廠", "SN-S-A-01");
    const hua = await activeUser("U2", "李小華");
    await activeUser("U1", "王小明");
    // A-01 範圍裡最後一天被預約；C-01 維修中；D-01 除役；B-01 有待處理報修
    await rules.commands.reserve({ actor: { type: "user", userId: hua.id }, now }, { liftId: a01.id, startDate: "2026-12-16", endDate: "2026-12-18" });
    await rules.commands.setLiftStatus(admin, c01.id, "maintenance");
    await rules.commands.setLiftStatus(admin, d01.id, "retired");
    await rules.commands.reportRepair({ actor: { type: "user", userId: hua.id }, channel: "chat", now }, { liftId: b01.id, description: "煞車怪怪的" });

    await pickSite("U1", "2026-12-14", "北廠", "2026-12-16");

    expect(lastReply()).toHaveLength(1);
    expect(bubbles(lastReply())).toHaveLength(1);
    const cards = rows(lastReply());
    expect(cards).toHaveLength(2);
    expect(cards[0].texts).toEqual(expect.arrayContaining(["北廠 SN-B-01", "二號車", "已有人報修"]));
    expect(cards[0].buttons).toEqual([
      expect.objectContaining({
        type: "postback",
        label: "預約",
        data: `action=book&lift=${b01.id}&start=2026-12-14&end=2026-12-16`,
        displayText: "預約 北廠 SN-B-01 · 12/14–12/16",
      }),
    ]);
    expect(cards[1].texts).toEqual(expect.arrayContaining(["北廠 SN-E-01", "五號車", "可預約"]));
    expect(cards[1].buttons).toEqual([expect.objectContaining({ label: "預約" })]);
    expect(lastReply()[0]).toEqual(
      expect.objectContaining({ altText: "12/14（一）–12/16（三），共 3 天 北廠可以預約的自走車：2 台" }),
    );
    expect(bubbles(lastReply())[0].texts).toEqual(expect.arrayContaining(["12/14（一）–12/16（三），共 3 天"]));
  });

  it("這個廠區沒有任何車整段都可以預約時，回覆說明，不出現選車卡片", async () => {
    const a01 = await createLift("A-01", "一號車");
    const hua = await activeUser("U2", "李小華");
    await activeUser("U1", "王小明");
    await rules.commands.reserve({ actor: { type: "user", userId: hua.id }, now }, { liftId: a01.id, startDate: "2026-12-15", endDate: "2026-12-15" });

    await pickSite("U1", "2026-12-14", "北廠", "2026-12-16");

    expect(lastReply()).toEqual([expect.objectContaining({ type: "text" })]);
    expect(lastReplyText()).toContain("北廠在 12/14（一）–12/16（三），共 3 天沒有自走車整段都可以預約");
  });

  it("廠區按鈕的日期已經不能預約時（例如隔天才按），回覆原因並重新給日期選擇器", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");

    await send(postback("U1", `action=site&site=${(await site()).id}&date=2026-12-12`));

    expect(lastReply()).toEqual([expect.objectContaining({ type: "text", text: expect.stringContaining("開始日只能選今天到 30 天後") })]);
    expect(quickReplies()).toEqual([expect.objectContaining({ type: "datetimepicker" }), GIVE_UP]);
  });

  it("廠區已經沒有自走車（例如車被換走），或按鈕的內容被竄改時，請他重新選擇", async () => {
    await createLift("A-01", "一號車");
    const empty = await site("空廠區");
    await activeUser("U1", "王小明");

    await send(postback("U1", `action=site&site=${empty.id}&date=2026-12-14`));
    expect(lastReplyText()).toContain("這個廠區目前沒有自走車");

    await send(postback("U1", "action=site&site=abc&date=2026-12-14"));
    expect(lastReplyText()).toContain("這個廠區目前沒有自走車");
  });

  it("一個廠區 30 台自走車時，仍然是一張泡泡列出全部的車", async () => {
    for (let i = 1; i <= 30; i++) await createLift(`A-${String(i).padStart(2, "0")}`, `${i} 號車`);
    await activeUser("U1", "王小明");

    await pickSite("U1", "2026-12-14");

    expect(lastReply()).toHaveLength(1);
    expect(bubbles(lastReply())).toHaveLength(1);
    expect(rows(lastReply())).toHaveLength(30);
    expect(rows(lastReply()).every((r) => r.buttons.length === 1)).toBe(true);
  });

  it("系統裡還沒有自走車時，說明目前沒有自走車可以預約", async () => {
    await activeUser("U1", "王小明");

    await send(postback("U1", "action=reserve-end&start=2026-12-14", "2026-12-14"));

    expect(lastReplyText()).toContain("目前沒有自走車");
  });

  it("規則不接受選的日期時（例如隔天才按舊的日期選擇器），回覆原因並重新給日期選擇器", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");

    await send(postback("U1", "action=reserve", "2027-01-13"));

    expect(lastReply()).toEqual([expect.objectContaining({ type: "text", text: expect.stringContaining("請重新選擇日期") })]);
    expect(quickReplies()).toEqual([expect.objectContaining({ type: "datetimepicker" }), GIVE_UP]);
  });

  it("按「預約」後先問「要加備註嗎？」，還不建立預約", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await pickSite("U1", "2026-12-14");
    const [book] = rows(lastReply())[0].buttons;

    await send(postback("U1", (book as { data: string }).data));

    expect(lastReply()).toHaveLength(1);
    expect(lastReplyText()).toContain("預約 北廠 SN-A-01 · 12/14（一）");
    expect(lastReplyText()).toContain("要加備註嗎？");
    expect(quickReplies()).toEqual([
      expect.objectContaining({ type: "postback", label: "不用備註，直接預約", displayText: "不用備註" }),
      GIVE_UP,
    ]);
    expect(lastReplyText()).toContain("按下方的「不用備註」直接預約；不預約了的話，按「算了」");
    expect((await rules.queries.dayStatus("2026-12-14"))[0].state).toBe("available");
  });

  it("問備註時直接回覆一則文字，就以它為備註建立預約，確認訊息附上備註", async () => {
    await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    await pickSite("U1", "2026-12-14");
    const [book] = rows(lastReply())[0].buttons;
    await send(postback("U1", (book as { data: string }).data));

    await send(text("U1", "  早上 7 點到場  "));

    const [receipt] = bubbles(lastReply());
    expect(lastReply()[0]).toEqual(expect.objectContaining({ type: "flex", altText: "預約成功：12/14（一） 北廠 SN-A-01" }));
    expect(receipt.texts).toEqual(
      expect.arrayContaining(["預約成功", "日期", "12/14（一）", "廠區", "北廠", "自走車", "SN-A-01", "備註", "早上 7 點到場"]),
    );
    // 收據附「我的預約」按鈕，和圖文選單的「我的預約」相同，和「同一段日期再預約一台」；還在取消期限內，下面再附「取消預約」
    expect(receipt.buttons).toEqual([
      expect.objectContaining({ type: "postback", label: "我的預約", data: "action=my-reservations" }),
      expect.objectContaining({ type: "postback", label: "同一段日期再預約一台" }),
      expect.objectContaining({ type: "postback", label: "取消預約" }),
    ]);
    await send(postback("U1", (receipt.buttons[0] as { data: string }).data));
    expect(bubbles(lastReply())[0].texts).toEqual(expect.arrayContaining(["北廠 SN-A-01", "備註：早上 7 點到場"]));
    const [mine] = await rules.queries.myReservations(u1.id, now);
    expect(mine.reservation.note).toBe("早上 7 點到場");
    // 預約完成後，之後的文字不再被當成備註
    await send(text("U1", "謝謝"));
    expect(lastReplyText()).toContain("請使用下方選單");
  });

  it("問備註時按「不用備註」可以略過，建立沒有備註的預約，回覆日期和出廠序號", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await pickSite("U1", "2026-12-14");
    const [book] = rows(lastReply())[0].buttons;
    await send(postback("U1", (book as { data: string }).data));

    await send(postback("U1", skipNoteButton().data));

    expect(lastReplyText()).toContain("預約成功");
    expect(lastReplyText()).not.toContain("備註");
    expect(bubbles(lastReply())[0].texts).toEqual(expect.arrayContaining(["12/14（一）", "北廠", "SN-A-01"]));
    const [day] = await rules.queries.dayStatus("2026-12-14");
    expect(day.reservation?.userName).toBe("王小明");
    expect(client.sent.some((s) => s.kind === "push")).toBe(false);
  });

  it("預約一段日期：收據把整段顯示成一筆，寫出日期範圍、星期、天數和出廠序號", async () => {
    await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    await pickSite("U1", "2026-12-19", "北廠", "2026-12-24");
    const [book] = rows(lastReply())[0].buttons;
    await send(postback("U1", (book as { data: string }).data));
    expect(lastReplyText()).toContain("預約 北廠 SN-A-01 · 12/19（六）–12/24（四），共 6 天");

    await send(postback("U1", skipNoteButton().data));

    expect(lastReply()).toEqual([
      expect.objectContaining({ type: "flex", altText: "預約成功：12/19（六）–12/24（四），共 6 天 北廠 SN-A-01" }),
    ]);
    expect(bubbles(lastReply())[0].texts).toEqual(
      expect.arrayContaining(["預約成功", "日期", "12/19（六）–12/24（四），共 6 天", "廠區", "北廠", "自走車", "SN-A-01"]),
    );
    const [mine] = await rules.queries.myReservations(u1.id, now);
    expect(mine.reservation).toEqual(expect.objectContaining({ startDate: "2026-12-19", endDate: "2026-12-24", activeDays: 6 }));
  });

  it("送出時範圍裡有一天被別人搶先：整段不成立，回覆列出卡住的日期", async () => {
    const a01 = await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    const hua = await activeUser("U2", "李小華");
    await pickSite("U1", "2026-12-14", "北廠", "2026-12-18");
    const [book] = rows(lastReply())[0].buttons;
    await send(postback("U1", (book as { data: string }).data));
    // 問備註的期間，李小華搶先預約了 12/16
    await rules.commands.reserve({ actor: { type: "user", userId: hua.id }, now }, { liftId: a01.id, startDate: "2026-12-16", endDate: "2026-12-16" });

    await send(postback("U1", skipNoteButton().data));

    expect(lastReplyText()).toMatch(/^預約失敗：/);
    expect(lastReplyText()).toContain("12/16（三）");
    expect(await rules.queries.myReservations(u1.id, now)).toEqual([]);
  });

  it("預約失敗時回覆規則模組給的原因，例如有人搶先一步預約了", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await activeUser("U2", "李小華");
    await pickSite("U1", "2026-12-14");
    const [book] = rows(lastReply())[0].buttons;
    await send(postback("U2", (book as { data: string }).data));
    await send(postback("U2", skipNoteButton().data));

    await send(postback("U1", (book as { data: string }).data));

    expect(lastReplyText()).toMatch(/^預約失敗：.+/);
    expect(client.sent.some((s) => s.kind === "push")).toBe(false);
  });

  it("問備註的期間被別人搶先預約了，回覆備註後回覆失敗原因", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await activeUser("U2", "李小華");
    await pickSite("U1", "2026-12-14");
    const [book] = rows(lastReply())[0].buttons;
    await send(postback("U1", (book as { data: string }).data));
    await send(postback("U2", (book as { data: string }).data));
    await send(postback("U2", skipNoteButton().data));

    await send(text("U1", "早上 7 點到場"));

    expect(lastReplyText()).toMatch(/^預約失敗：.*李小華/);
    expect((await rules.queries.dayStatus("2026-12-14"))[0].reservation?.userName).toBe("李小華");
  });

  it("問備註時傳來貼圖或太長的備註：請他重新輸入，仍可以按「不用備註」", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await pickSite("U1", "2026-12-14");
    const [book] = rows(lastReply())[0].buttons;
    await send(postback("U1", (book as { data: string }).data));

    await send(sticker("U1"));
    expect(lastReplyText()).toContain("請用文字回覆備註");
    expect(lastReplyText()).toContain("按下方的「不用備註」直接預約；不預約了的話，按「算了」");
    expect(quickReplies()).toEqual([expect.objectContaining({ label: "不用備註，直接預約" }), GIVE_UP]);

    await send(text("U1", "字".repeat(201)));
    expect(lastReplyText()).toContain("備註最多 200 個字，請重新輸入備註");
    expect(lastReplyText()).toContain("按下方的「不用備註」直接預約；不預約了的話，按「算了」");
    expect(quickReplies()).toEqual([expect.objectContaining({ label: "不用備註，直接預約" }), GIVE_UP]);
    expect((await rules.queries.dayStatus("2026-12-14"))[0].state).toBe("available");

    await send(text("U1", "下午才用"));
    expect(lastReplyText()).toContain("預約成功");
    expect(bubbles(lastReply())[0].texts).toEqual(expect.arrayContaining(["備註", "下午才用"]));
  });

  it("按「算了」只回覆這次不預約了，不建立預約、不寫操作紀錄，已經成立的預約不受影響", async () => {
    const a01 = await createLift("A-01", "一號車");
    await createLift("A-02", "二號車");
    const u1 = await activeUser("U1", "王小明");
    await rules.commands.reserve({ actor: { type: "user", userId: u1.id }, now }, { liftId: a01.id, startDate: "2026-12-20", endDate: "2026-12-20" });
    const audits = (await rules.queries.listAuditLog()).length;
    await send(menu("U1", "reserve", "2026-12-14"));

    await send(postback("U1", quickReplies().at(-1)!.data));

    expect(lastReply()).toEqual([{ type: "text", text: "好的，這次不預約了，已經成立的預約不受影響。要預約時，請重新點「預約自走車」。" }]);
    expect((await rules.queries.myReservations(u1.id, now)).map((m) => m.reservation.startDate)).toEqual(["2026-12-20"]);
    expect(await rules.queries.listAuditLog()).toHaveLength(audits);
  });

  it("問備註時按「算了」，就放棄這次預約，之後的文字不會被當成備註", async () => {
    await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    await pickSite("U1", "2026-12-14");
    const [book] = rows(lastReply())[0].buttons;
    await send(postback("U1", (book as { data: string }).data));

    await send(postback("U1", quickReplies().at(-1)!.data));
    expect(lastReplyText()).toBe("好的，這次不預約了，已經成立的預約不受影響。要預約時，請重新點「預約自走車」。");
    await send(text("U1", "早上 7 點到場"));

    expect(lastReplyText()).toContain("請使用下方選單");
    expect(await rules.queries.myReservations(u1.id, now)).toEqual([]);
  });

  it("問備註時直接打字回覆「算了」，和按按鈕一樣放棄這次預約，不會變成備註", async () => {
    await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    await pickSite("U1", "2026-12-14");
    const [book] = rows(lastReply())[0].buttons;
    await send(postback("U1", (book as { data: string }).data));

    await send(text("U1", " 算了 "));
    expect(lastReplyText()).toBe("好的，這次不預約了，已經成立的預約不受影響。要預約時，請重新點「預約自走車」。");
    await send(text("U1", "早上 7 點到場"));

    expect(lastReplyText()).toContain("請使用下方選單");
    expect(await rules.queries.myReservations(u1.id, now)).toEqual([]);
  });

  it("問備註時改點其他功能，就放棄這次預約，之後的文字不會被當成備註", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await pickSite("U1", "2026-12-14");
    const [book] = rows(lastReply())[0].buttons;
    await send(postback("U1", (book as { data: string }).data));

    await send(menu("U1", "my-reservations"));
    await send(text("U1", "早上 7 點到場"));

    expect(lastReplyText()).toContain("請使用下方選單");
    expect((await rules.queries.dayStatus("2026-12-14"))[0].state).toBe("available");
  });

  it("已經不能預約的車（例如被搶先），按「預約」時直接回覆原因，不問備註", async () => {
    const a01 = await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    const u2 = await activeUser("U2", "李小華");
    await rules.commands.reserve({ actor: { type: "user", userId: u2.id }, now }, { liftId: a01.id, startDate: "2026-12-14" , endDate: "2026-12-14" });

    await send(postback("U1", `action=book&lift=${a01.id}&date=2026-12-14`));

    expect(lastReplyText()).toMatch(/^預約失敗：.*李小華/);
    expect(lastReplyText()).not.toContain("要加備註嗎");
  });

  it("按鈕的內容被竄改時，回覆無法處理", async () => {
    await activeUser("U1", "王小明");

    await send(postback("U1", "action=book&lift=abc&date=2026-12-14"));

    expect(lastReplyText()).toContain("預約失敗");
  });

  it("待啟用的使用者按「預約」按鈕時，不會建立預約", async () => {
    const a01 = await createLift("A-01", "一號車");
    await join("U1", "王小明");

    await send(postback("U1", `action=book&lift=${a01.id}&date=2026-12-14`));

    expect(lastReplyText()).toContain("尚未啟用");
    expect((await rules.queries.dayStatus("2026-12-14"))[0].state).toBe("available");
  });
});

describe("傳送預約文字", () => {
  /** 按「看其他空車」：沿用同一段日期和那台車的廠區 */
  const otherLifts = (siteId: number, start: string, end: string) =>
    expect.objectContaining({ type: "postback", label: "看其他空車", data: `action=site&site=${siteId}&start=${start}&end=${end}` });

  const NOT_UNDERSTOOD = "看不懂這段預約內容。\n請回平台重新選擇自走車，或點下方選單的「預約自走車」。";

  /** 選好車、等待故障描述 */
  async function startRepair(lineUserId: string, liftId: number) {
    await send(postback(lineUserId, `action=repair-lift&lift=${liftId}`));
    expect(lastReplyText()).toContain("故障");
  }

  /** 按下「預約」、等待備註 */
  async function startBooking(lineUserId: string, liftId: number, date: string) {
    await send(postback(lineUserId, `action=book&lift=${liftId}&start=${date}&end=${date}`));
    expect(lastReplyText()).toContain("要加備註嗎？");
  }

  it("傳送一段日期的文字後直接問備註，還不建立預約、不寫操作紀錄；回覆備註後才建立", async () => {
    await createLift("A-02", "二號車", "北部廠區");
    const u1 = await activeUser("U1", "王小明");
    const audits = (await rules.queries.listAuditLog()).length;

    await send(text("U1", "預約自走車 北部廠區 SN-A-02 2026/12/22–2026/12/24"));

    expect(lastReply()).toHaveLength(1);
    expect(lastReplyText()).toContain("預約 北部廠區 SN-A-02 · 12/22（二）–12/24（四），共 3 天\n要加備註嗎？");
    expect(quickReplies()).toEqual([expect.objectContaining({ label: "不用備註，直接預約" }), GIVE_UP]);
    expect(await rules.queries.myReservations(u1.id, now)).toEqual([]);
    expect(await rules.queries.listAuditLog()).toHaveLength(audits);

    await send(text("U1", "早上 7 點到場"));

    expect(lastReplyText()).toContain("預約成功");
    const mine = await rules.queries.myReservations(u1.id, now);
    expect(mine.map(({ reservation: r }) => [r.startDate, r.endDate, r.note])).toEqual([["2026-12-22", "2026-12-24", "早上 7 點到場"]]);
    expect(client.sent.some((s) => s.kind === "push" && messagesText(s.messages).includes("預約成功"))).toBe(false);
  });

  it("傳送一天的文字後按「不用備註」，建立那一天的預約", async () => {
    await createLift("A-02", "二號車", "北部廠區");
    const u1 = await activeUser("U1", "王小明");

    await send(text("U1", "預約自走車 北部廠區 SN-A-02 2026/12/22"));
    expect(await rules.queries.myReservations(u1.id, now)).toEqual([]);
    await send(postback("U1", skipNoteButton().data));

    expect(lastReplyText()).toContain("預約成功");
    const mine = await rules.queries.myReservations(u1.id, now);
    expect(mine.map(({ reservation: r }) => [r.startDate, r.endDate, r.note])).toEqual([["2026-12-22", "2026-12-22", ""]]);
  });

  it("模組產生的文字直接看得懂，廠區名稱和出廠序號含有空白時也一樣", async () => {
    await createLift("A 02", "二號車", "北部 二廠");
    await createLift("02", "三號車", "北部 二廠");
    await activeUser("U1", "王小明");

    await send(text("U1", formatReservationText({ siteName: "北部 二廠", serialNumber: "SN-A 02" }, { from: "2026-12-22", to: "2026-12-24" })));

    expect(lastReplyText()).toContain("預約 北部 二廠 SN-A 02 · 12/22（二）–12/24（四），共 3 天");
  });

  it("再傳一次改成另一台車和別的日期的文字，照改後的內容預約，前一筆不成立", async () => {
    await createLift("A-02", "二號車", "北部廠區");
    await createLift("A-03", "三號車", "北部廠區");
    const u1 = await activeUser("U1", "王小明");
    await send(text("U1", "預約自走車 北部廠區 SN-A-02 2026/12/22"));

    await send(text("U1", "預約自走車 北部廠區 SN-A-03 2026/12/25"));
    await send(text("U1", "下午才用"));

    const mine = await rules.queries.myReservations(u1.id, now);
    expect(mine.map((m) => [m.lift.code, m.reservation.startDate, m.reservation.note])).toEqual([["A-03", "2026-12-25", "下午才用"]]);
  });

  it("自己在這段日期已經有預約時，先提醒再問備註，不擋", async () => {
    const a01 = await createLift("A-01", "一號車");
    await createLift("A-02", "二號車");
    const u1 = await activeUser("U1", "王小明");
    await rules.commands.reserve({ actor: { type: "user", userId: u1.id }, now }, { liftId: a01.id, startDate: "2026-12-15", endDate: "2026-12-16" });

    await send(text("U1", "預約自走車 北廠 SN-A-02 2026/12/14–2026/12/20"));

    expect(lastReply()).toHaveLength(2);
    expect(messagesText(lastReply().slice(0, 1))).toBe("提醒：你在 12/15（二）–12/16（三）已經預約了 北廠 SN-A-01。");
    expect(messagesText(lastReply().slice(1))).toContain("要加備註嗎？");
    await send(postback("U1", skipNoteButton().data));
    expect(await rules.queries.myReservations(u1.id, now)).toHaveLength(2);
  });

  it("等待故障描述時傳送，直接開始新的預約，不建立報修，下一則文字是備註", async () => {
    const a01 = await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    await startRepair("U1", a01.id);

    await send(text("U1", "預約自走車 北廠 SN-A-01 2026/12/14"));
    expect(lastReplyText()).toContain("要加備註嗎？");
    await send(text("U1", "搬料用"));

    expect(await rules.queries.openRepairCounts()).toEqual({});
    expect((await rules.queries.myReservations(u1.id, now)).map((m) => m.reservation.note)).toEqual(["搬料用"]);
  });

  it.each([
    ["看不懂車", "預約自走車 北廠 SN-Z-99 2026/12/14"],
    ["日期不存在", "預約自走車 北廠 SN-A-01 2026/02/30"],
    ["日期少了年份", "預約自走車 北廠 SN-A-01 2026/12/14–12/16"],
    ["日期加上星期", "預約自走車 北廠 SN-A-01 2026/12/14（一）"],
    ["日期已經過去", "預約自走車 北廠 SN-A-01 2026/12/12"],
  ])("等待故障描述或備註時傳送%s的文字，也放棄做到一半的，不建立報修和前一筆預約", async (_, message) => {
    const a01 = await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");

    for (const start of [() => startRepair("U1", a01.id), () => startBooking("U1", a01.id, "2026-12-20")]) {
      await start();
      await send(text("U1", message));
      expect(lastReplyText()).toMatch(/^(看不懂這段預約內容|預約失敗)/);
      await send(text("U1", "謝謝"));
      expect(lastReplyText()).toContain("請使用下方選單");
    }

    expect(await rules.queries.openRepairCounts()).toEqual({});
    expect(await rules.queries.myReservations(u1.id, now)).toEqual([]);
  });

  it("以「預約自走車」開頭但結尾不是日期：等備註時是備註，等故障描述時是故障描述，都沒有時回覆看不懂", async () => {
    const a01 = await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    const message = "預約自走車要載隔間板";

    await startBooking("U1", a01.id, "2026-12-20");
    await send(text("U1", message));
    expect((await rules.queries.myReservations(u1.id, now)).map((m) => m.reservation.note)).toEqual([message]);

    await startRepair("U1", a01.id);
    await send(text("U1", message));
    expect(await rules.queries.openRepairCounts()).toEqual({ [a01.id]: 1 });

    await send(text("U1", message));
    expect(lastReply()).toEqual([{ type: "text", text: NOT_UNDERSTOOD }]);
  });

  it("車被別人搶走時回覆原因，附「看其他空車」和「算了」；「看其他空車」列出同一段日期、同一個廠區的車", async () => {
    const a01 = await createLift("A-01", "一號車");
    await createLift("A-02", "二號車");
    await createLift("B-01", "南廠一號", "南廠");
    await activeUser("U1", "王小明");
    const hua = await activeUser("U2", "李小華");
    await rules.commands.reserve({ actor: { type: "user", userId: hua.id }, now }, { liftId: a01.id, startDate: "2026-12-15", endDate: "2026-12-15" });

    await send(text("U1", "預約自走車 北廠 SN-A-01 2026/12/14–2026/12/16"));

    expect(lastReplyText()).toMatch(/^預約失敗：.*12\/15（二）/);
    expect(quickReplies()).toEqual([otherLifts(a01.siteId, "2026-12-14", "2026-12-16"), GIVE_UP]);

    const [other] = quickReplies();
    await send(postback("U1", other.type === "postback" ? other.data : ""));
    expect(lastReplyText()).toContain("12/14（一）–12/16（三），共 3 天");
    expect(rows(lastReply()).map((r) => r.texts[0])).toEqual(["北廠 SN-A-02"]);
  });

  it("車維修中時回覆維修中不能預約，附「看其他空車」和「算了」", async () => {
    const a01 = await createLift("A-01", "一號車");
    await rules.commands.setLiftStatus(admin, a01.id, "maintenance");
    await activeUser("U1", "王小明");

    await send(text("U1", "預約自走車 北廠 SN-A-01 2026/12/14"));

    expect(lastReplyText()).toMatch(/^預約失敗：.*維修中，不能預約/);
    expect(quickReplies()).toEqual([otherLifts(a01.siteId, "2026-12-14", "2026-12-14"), GIVE_UP]);
  });

  it("產生的預約文字用「廠區＋出廠序號」，傳送後問「要加備註嗎？」並寫出「北部廠區 19827」，預約到同一台車", async () => {
    const lift = await createLift("3", "三號車", "北部廠區", "19827");
    const u1 = await activeUser("U1", "王小明");
    const message = formatReservationText({ siteName: "北部廠區", serialNumber: lift.serialNumber }, { from: "2026-12-22", to: "2026-12-24" });

    expect(message).toBe("預約自走車 北部廠區 19827 2026/12/22–2026/12/24");
    await send(text("U1", message));

    expect(lastReplyText()).toContain("預約 北部廠區 19827 · 12/22（二）–12/24（四），共 3 天\n要加備註嗎？");
    await send(postback("U1", skipNoteButton().data));
    expect((await rules.queries.myReservations(u1.id, now)).map((m) => m.lift.id)).toEqual([lift.id]);
  });

  it("同廠區有一台已除役、一台未除役的同序號車時，對到未除役那台", async () => {
    const retired = await createLift("3", "舊車", "北部廠區", "19827");
    await rules.commands.setLiftStatus(admin, retired.id, "retired");
    const active = await createLift("5", "新車", "北部廠區", "19827");
    const u1 = await activeUser("U1", "王小明");

    await send(text("U1", "預約自走車 北部廠區 19827 2026/12/22"));
    expect(lastReplyText()).toContain("預約 北部廠區 19827 · 12/22（二）\n要加備註嗎？");
    await send(postback("U1", skipNoteButton().data));

    expect((await rules.queries.myReservations(u1.id, now)).map((m) => m.lift.id)).toEqual([active.id]);
  });

  it("只對到已除役的車時回覆看不懂", async () => {
    const a01 = await createLift("A-01", "一號車");
    await rules.commands.setLiftStatus(admin, a01.id, "retired");
    await activeUser("U1", "王小明");

    await send(text("U1", "預約自走車 北廠 SN-A-01 2026/12/14"));

    expect(lastReply()).toEqual([{ type: "text", text: NOT_UNDERSTOOD }]);
  });

  it("對到進場檢查中的車時回覆看不懂", async () => {
    await createLift(null, "新進的車", "北部廠區", "19827");
    await activeUser("U1", "王小明");

    await send(text("U1", "預約自走車 北部廠區 19827 2026/12/14"));

    expect(lastReply()).toEqual([{ type: "text", text: NOT_UNDERSTOOD }]);
  });

  it("帶車號的舊預約文字（沒有車的出廠序號是那個車號）回覆看不懂，不建立預約", async () => {
    await createLift("3", "三號車", "北部廠區", "19827");
    const u1 = await activeUser("U1", "王小明");

    await send(text("U1", "預約自走車 北部廠區 3 2026/12/22–2026/12/24"));

    expect(lastReply()).toEqual([{ type: "text", text: NOT_UNDERSTOOD }]);
    expect(await rules.queries.myReservations(u1.id, now)).toEqual([]);
  });

  it.each([
    ["已經過去", "2026/12/12", "開始日只能選今天到 30 天後"],
    ["超過 30 天後", "2027/01/13", "開始日只能選今天到 30 天後"],
    ["超過 14 天", "2026/12/14–2026/12/28", "一次最多預約 14 天"],
    ["結束日早於開始日", "2026/12/16–2026/12/14", "結束日不能早於開始日"],
  ])("日期不能預約（%s）時回覆原因，只附「算了」", async (_, dates, reason) => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");

    await send(text("U1", `預約自走車 北廠 SN-A-01 ${dates}`));

    expect(lastReplyText()).toBe(`預約失敗：${reason}`);
    expect(quickReplies()).toEqual([GIVE_UP]);
  });

  it("對不到車、對到不只一台或日期不存在時，回覆看不懂並說明怎麼重來", async () => {
    await createLift("1", "一號車", "北廠 A", "02");
    await createLift("2", "二號車", "北廠", "A 02");
    await activeUser("U1", "王小明");

    for (const rest of ["北廠 Z-99 2026/12/14", "北廠 A 02 2026/12/14", "北廠 A 02 2026/13/01", "2026/12/14"]) {
      await send(text("U1", `預約自走車 ${rest}`));
      expect(lastReply()).toEqual([{ type: "text", text: NOT_UNDERSTOOD }]);
    }
  });

  it("未加入、缺電話或工種、待啟用、已停用的人傳送時，回覆和現在一樣，不進入預約", async () => {
    await createLift("A-01", "一號車");
    const message = "預約自走車 北廠 SN-A-01 2026/12/14";

    // 還沒加入：和其他文字一樣走加入流程
    await send(text("U1", message));
    expect(lastReplyText()).toContain("請回覆你的手機或電話號碼");

    await join("U2", "李小華");
    await send(text("U2", message));
    expect(lastReplyText()).toContain("等管理者啟用");

    const u3 = await activeUser("U3", "陳大同");
    await rules.commands.disableUser(admin, u3.id);
    await send(text("U3", message));
    expect(lastReplyText()).toContain("你的帳號已停用");

    const u4 = await activeUser("U4", "林小美");
    await store.users.update(u4.id, { trade: null });
    await send(text("U4", message));
    expect(lastReplyText()).toContain("補填你的工種");
    await store.users.update(u4.id, { phone: null });
    await send(text("U4", message));
    expect(lastReplyText()).toContain("請回覆你的手機或電話號碼");

    expect((await rules.queries.dayStatus("2026-12-14"))[0].state).toBe("available");
    expect(client.sent.some((s) => messagesText(s.messages).includes("要加備註嗎"))).toBe(false);
  });
});

describe("我的預約與取消", () => {
  async function reserveAs(lineUserId: string, liftId: number, date: string) {
    const u = await rules.queries.findUserByLineUserId(lineUserId);
    const result = await rules.commands.reserve({ actor: { type: "user", userId: u!.id }, now }, { liftId, startDate: date, endDate: date });
    if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
    return result.value;
  }

  it("沒有預約時，說明目前沒有預約", async () => {
    await activeUser("U1", "王小明");

    await send(menu("U1", "my-reservations"));

    expect(lastReply()).toEqual([{ type: "text", text: expect.stringContaining("目前沒有預約") }]);
  });

  it("列出自己今天以後的有效預約；前一天以前的有「取消」按鈕，當天的沒有", async () => {
    const a01 = await createLift("A-01", "一號車");
    const b01 = await createLift("B-01", "二號車");
    await activeUser("U1", "王小明");
    await activeUser("U2", "李小華");
    await reserveAs("U1", a01.id, "2026-12-13");
    await reserveAs("U1", b01.id, "2026-12-15");
    await reserveAs("U2", a01.id, "2026-12-15");

    await send(menu("U1", "my-reservations"));

    const cards = bubbles(lastReply());
    expect(cards).toHaveLength(2);
    expect(cards[0].texts).toEqual(expect.arrayContaining(["12/13（日）", "北廠 SN-A-01", "一號車"]));
    expect(cards[0].buttons).toEqual([]);
    expect(cards[1].texts).toEqual(expect.arrayContaining(["12/15（二）", "北廠 SN-B-01", "二號車"]));
    expect(cards[1].buttons).toEqual([
      expect.objectContaining({ type: "postback", label: "取消", data: expect.stringContaining("action=cancel") }),
    ]);
  });

  it("我的預約卡片上顯示備註；沒有備註的不顯示", async () => {
    const a01 = await createLift("A-01", "一號車");
    const b01 = await createLift("B-01", "二號車");
    const u1 = await activeUser("U1", "王小明");
    const ctx = { actor: { type: "user" as const, userId: u1.id }, now };
    await rules.commands.reserve(ctx, { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14", note: "早上 7 點到場" });
    await rules.commands.reserve(ctx, { liftId: b01.id, startDate: "2026-12-15", endDate: "2026-12-15" });

    await send(menu("U1", "my-reservations"));

    const cards = bubbles(lastReply());
    expect(cards[0].texts).toContain("備註：早上 7 點到場");
    expect(cards[1].texts.some((t) => t.startsWith("備註"))).toBe(false);
  });

  /** 我的預約 → 第一張卡片的「取消」，回傳「確定取消？」卡片上的按鈕 */
  async function askCancel(lineUserId: string) {
    await send(menu(lineUserId, "my-reservations"));
    const [cancel] = bubbles(lastReply())[0].buttons;
    await send(postback(lineUserId, (cancel as { data: string }).data));
    const [confirm, keep] = bubbles(lastReply())[0].buttons as { data: string; label: string }[];
    return { cancel: cancel as { data: string }, confirm, keep };
  }

  it("按「取消」後先問「確定取消？」（確認／算了），還不取消", async () => {
    const a01 = await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    await reserveAs("U1", a01.id, "2026-12-14");

    const { confirm, keep } = await askCancel("U1");

    expect(lastReply()).toEqual([
      expect.objectContaining({ type: "flex", altText: "確定取消 12/14（一） 北廠 SN-A-01 的預約？" }),
    ]);
    expect(bubbles(lastReply())[0].texts).toEqual(expect.arrayContaining(["確定取消？", "12/14（一）", "北廠 SN-A-01"]));
    expect([confirm, keep]).toEqual([
      expect.objectContaining({ type: "postback", label: "確認", data: expect.stringContaining("action=cancel-confirm") }),
      expect.objectContaining({ type: "postback", label: "算了" }),
    ]);
    expect(await rules.queries.myReservations(u1.id, now)).toHaveLength(1);
  });

  it("按「確認」才取消並回覆確認，不使用推播", async () => {
    const a01 = await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    await reserveAs("U1", a01.id, "2026-12-14");
    const { confirm } = await askCancel("U1");

    await send(postback("U1", confirm.data));

    expect(lastReplyText()).toContain("已取消");
    expect(lastReplyText()).toContain("12/14（一）");
    expect(lastReplyText()).toContain("北廠 SN-A-01");
    expect(await rules.queries.myReservations(u1.id, now)).toEqual([]);
    expect(client.sent.some((s) => s.kind === "push")).toBe(false);
  });

  it("按「算了」不會取消，預約保留", async () => {
    const a01 = await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    await reserveAs("U1", a01.id, "2026-12-14");
    const { keep } = await askCancel("U1");

    await send(postback("U1", keep.data));

    expect(lastReplyText()).toContain("預約保留");
    expect(await rules.queries.myReservations(u1.id, now)).toHaveLength(1);
  });

  it("再按一次已經取消的「確認」或「取消」，回覆已經取消了", async () => {
    const a01 = await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await reserveAs("U1", a01.id, "2026-12-14");
    const { cancel, confirm } = await askCancel("U1");
    await send(postback("U1", confirm.data));

    await send(postback("U1", confirm.data));
    expect(lastReplyText()).toBe("這筆預約已經取消了（12/14（一））。");
    // 已經取消的預約再按「取消」，不再問「確定取消？」
    await send(postback("U1", cancel.data));
    expect(lastReplyText()).toBe("這筆預約已經取消了（12/14（一））。");
  });

  it("當天的預約（例如卡片是前一天拿到的）按「取消」時，直接說明不能取消，不問確認", async () => {
    const a01 = await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    const r = await reserveAs("U1", a01.id, "2026-12-13");

    await send(postback("U1", `action=cancel&reservation=${r.id}`));

    expect(lastReplyText()).toBe("取消失敗：預約當天不能取消，如需更改請聯絡管理者");
  });

  it("送出別人預約的取消請求時，回覆規則模組給的原因", async () => {
    const a01 = await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await activeUser("U2", "李小華");
    const r = await reserveAs("U1", a01.id, "2026-12-14");

    await send(postback("U2", `action=cancel&reservation=${r.id}`));
    expect(lastReplyText()).toMatch(/^取消失敗：.+/);
    await send(postback("U2", `action=cancel-confirm&reservation=${r.id}`));
    expect(lastReplyText()).toMatch(/^取消失敗：.+/);
    expect((await rules.queries.dayStatus("2026-12-14"))[0].reservation?.userName).toBe("王小明");
  });

  it("按鈕的內容被竄改時，回覆無法處理", async () => {
    await activeUser("U1", "王小明");

    await send(postback("U1", "action=cancel&reservation=abc"));
    expect(lastReplyText()).toMatch(/^取消失敗：.+/);
    await send(postback("U1", "action=cancel-confirm&reservation=abc"));
    expect(lastReplyText()).toMatch(/^取消失敗：.+/);
  });
});

describe("一段日期的我的預約、取消與提早結束", () => {
  /** 某個時間點的轉接層（同一個規則模組和 client） */
  const at = (iso: string) => createLineAdapter({ rules, client, channelSecret: SECRET, now: () => new Date(iso) });

  /** 替使用者預約一段日期；開始日在過去時（進行中的預約）由管理者補登 */
  async function reserveRange(lineUserId: string, liftId: number, startDate: string, endDate: string, note?: string) {
    const u = await rules.queries.findUserByLineUserId(lineUserId);
    const result = startDate < "2026-12-13"
      ? await rules.commands.adminReserve(admin, { userId: u!.id, liftId, startDate, endDate, note })
      : await rules.commands.reserve({ actor: { type: "user", userId: u!.id }, now }, { liftId, startDate, endDate, note });
    if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
    return result.value;
  }

  it("我的預約把一段顯示成一筆：日期範圍、星期、天數、出廠序號；只有一天時只顯示那一天", async () => {
    const a01 = await createLift("A-01", "一號車");
    const b01 = await createLift("B-01", "二號車");
    await activeUser("U1", "王小明");
    await reserveRange("U1", a01.id, "2026-12-19", "2026-12-24");
    await reserveRange("U1", b01.id, "2026-12-26", "2026-12-26");

    await send(menu("U1", "my-reservations"));

    expect(lastReply()).toEqual([expect.objectContaining({ type: "flex", altText: "我的預約：共 2 筆" })]);
    const cards = bubbles(lastReply());
    expect(cards).toHaveLength(2);
    expect(cards[0].texts).toEqual(expect.arrayContaining(["12/19（六）–12/24（四），共 6 天", "北廠 SN-A-01"]));
    expect(cards[1].texts).toEqual(expect.arrayContaining(["12/26（六）", "北廠 SN-B-01"]));
    expect(cards[1].texts.some((t) => t.includes("共"))).toBe(false);
  });

  it("開始日前一天 23:59 前顯示「取消」，確認後整段取消；開始日當天 00:00 起不顯示「取消」", async () => {
    const a01 = await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    await reserveRange("U1", a01.id, "2026-12-15", "2026-12-17");

    const lastMinute = at("2026-12-14T23:59:00+08:00");
    await lastMinute.handleEvent(menu("U1", "my-reservations"));
    const [cancel] = bubbles(lastReply())[0].buttons as { label: string; data: string }[];
    expect(cancel.label).toBe("取消");
    await lastMinute.handleEvent(postback("U1", cancel.data));
    expect(lastReply()).toEqual([expect.objectContaining({ altText: "確定取消 12/15（二）–12/17（四），共 3 天 北廠 SN-A-01 的預約？" })]);
    const [confirm] = bubbles(lastReply())[0].buttons as { data: string }[];
    await lastMinute.handleEvent(postback("U1", confirm.data));
    expect(lastReplyText()).toContain("已取消預約");
    expect(lastReplyText()).toContain("12/15（二）–12/17（四），共 3 天");
    expect(await rules.queries.myReservations(u1.id, now)).toEqual([]);

    await reserveRange("U1", a01.id, "2026-12-15", "2026-12-17");
    const startDay = at("2026-12-15T00:00:00+08:00");
    await startDay.handleEvent(menu("U1", "my-reservations"));
    expect(bubbles(lastReply())[0].buttons.map((b) => b.label)).not.toContain("取消");
  });

  it("開始以後、不是最後一天時顯示「結束」；按下先問「確定今天結束？」（確認／算了），還不結束", async () => {
    const a01 = await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    await reserveRange("U1", a01.id, "2026-12-13", "2026-12-16");

    await send(menu("U1", "my-reservations"));
    const [end] = bubbles(lastReply())[0].buttons as { label: string; data: string }[];
    expect(end).toEqual(expect.objectContaining({ label: "結束", data: expect.stringContaining("action=end") }));
    await send(postback("U1", end.data));

    expect(lastReply()).toEqual([
      expect.objectContaining({ type: "flex", altText: "確定今天結束 12/13（日）–12/16（三），共 4 天 北廠 SN-A-01 的預約？" }),
    ]);
    expect(bubbles(lastReply())[0].texts).toEqual(expect.arrayContaining(["確定今天結束？"]));
    const [confirm, keep] = bubbles(lastReply())[0].buttons as { label: string; data: string }[];
    expect([confirm.label, keep.label]).toEqual(["確認", "算了"]);
    expect((await rules.queries.myReservations(u1.id, now))[0].reservation.activeRange).toEqual({ from: "2026-12-13", to: "2026-12-16" });

    await send(postback("U1", keep.data));
    expect(lastReplyText()).toContain("預約保留");
    expect((await rules.queries.myReservations(u1.id, now))[0].reservation.activeRange).toEqual({ from: "2026-12-13", to: "2026-12-16" });
  });

  it("確定今天結束後：今天仍有效，明天起的日子釋出給別人預約，回覆確認訊息（不推播）", async () => {
    const a01 = await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    await activeUser("U2", "李小華");
    await reserveRange("U1", a01.id, "2026-12-12", "2026-12-16");
    await send(menu("U1", "my-reservations"));
    const [end] = bubbles(lastReply())[0].buttons as { data: string }[];
    await send(postback("U1", end.data));
    const [confirm] = bubbles(lastReply())[0].buttons as { data: string }[];

    await send(postback("U1", confirm.data));

    expect(lastReplyText()).toContain("已提早結束");
    expect(lastReplyText()).toContain("今天 12/13（日）是最後一天");
    expect(lastReplyText()).toContain("12/14（一）–12/16（三） 已釋出");
    expect(client.sent.some((s) => s.kind === "push")).toBe(false);
    const [mine] = await rules.queries.myReservations(u1.id, now);
    expect(mine.reservation.activeRange).toEqual({ from: "2026-12-12", to: "2026-12-13" });
    expect((await rules.queries.dayStatus("2026-12-13"))[0].state).toBe("reserved");
    expect((await rules.queries.dayStatus("2026-12-14"))[0].state).toBe("available");
    // 別人可以預約釋出的日子
    await pickSite("U2", "2026-12-14", "北廠", "2026-12-16");
    expect(rows(lastReply())).toHaveLength(1);
  });

  it("最後一天不顯示「結束」也不顯示「取消」，改寫明今天是最後一天；只有一天的預約當天也一樣", async () => {
    const a01 = await createLift("A-01", "一號車");
    const b01 = await createLift("B-01", "二號車");
    await activeUser("U1", "王小明");
    await reserveRange("U1", a01.id, "2026-12-11", "2026-12-13");
    await activeUser("U2", "李小華");
    await reserveRange("U2", b01.id, "2026-12-13", "2026-12-13");

    await send(menu("U1", "my-reservations"));
    expect(bubbles(lastReply())[0].buttons).toEqual([]);
    expect(bubbles(lastReply())[0].texts).toContain("今天是最後一天，不能取消或提早結束；如需更改請聯絡管理者");
    await send(menu("U2", "my-reservations"));
    expect(bubbles(lastReply())[0].buttons).toEqual([]);
  });

  it("舊按鈕：預約先被改派、之後又被管理者取消時，回覆已被管理者取消", async () => {
    const a01 = await createLift("A-01", "一號車");
    const b05 = await createLift("B-05", "南廠五號", "南廠");
    await activeUser("U1", "王小明");
    const r = await reserveRange("U1", a01.id, "2026-12-20", "2026-12-21");
    await rules.commands.reassignReservation(admin, r.id, b05.id);
    await rules.commands.adminCancelReservation(admin, r.id);

    await send(postback("U1", `action=cancel&reservation=${r.id}&lift=${a01.id}&date=2026-12-21`));

    expect(lastReplyText()).toBe("這筆預約已被管理者取消（12/20（日）–12/21（一），共 2 天）。");
  });

  it("收據：開始日就是今天、而且不只一天時，附「結束」而不是「取消預約」", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await pickSite("U1", "2026-12-13", "北廠", "2026-12-15");
    await send(postback("U1", (rows(lastReply())[0].buttons[0] as { data: string }).data));
    await send(postback("U1", skipNoteButton().data));

    expect(bubbles(lastReply())[0].buttons.map((b) => b.label)).toEqual(["我的預約", "同一段日期再預約一台", "結束"]);
  });

  it("舊按鈕：預約已經結束（最後一天過了）時回覆原因，不問確認", async () => {
    const a01 = await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await reserveRange("U1", a01.id, "2026-12-13", "2026-12-15");
    await send(menu("U1", "my-reservations"));
    const [end] = bubbles(lastReply())[0].buttons as { data: string }[];

    await at("2026-12-16T09:00:00+08:00").handleEvent(postback("U1", end.data));

    expect(lastReplyText()).toBe("這筆預約已經結束了（12/13（日）–12/15（二），共 3 天）。");
  });

  it("舊按鈕：預約已經取消、已提早結束、已被管理者取消時，分別回覆原因", async () => {
    const a01 = await createLift("A-01", "一號車");
    const b01 = await createLift("B-01", "二號車");
    const c01 = await createLift("C-01", "三號車");
    const u1 = await activeUser("U1", "王小明");
    const ctx = { actor: { type: "user" as const, userId: u1.id }, now };
    const cancelled = await reserveRange("U1", a01.id, "2026-12-20", "2026-12-21");
    await rules.commands.cancelReservation(ctx, cancelled.id);
    const endedEarly = await reserveRange("U1", b01.id, "2026-12-13", "2026-12-15");
    await rules.commands.endReservationEarly(ctx, endedEarly.id);
    const byManager = await reserveRange("U1", c01.id, "2026-12-23", "2026-12-24");
    await rules.commands.adminCancelReservation(admin, byManager.id);

    await send(postback("U1", `action=cancel&reservation=${cancelled.id}&lift=${a01.id}&date=2026-12-21`));
    expect(lastReplyText()).toBe("這筆預約已經取消了（12/20（日）–12/21（一），共 2 天）。");
    await send(postback("U1", `action=end&reservation=${endedEarly.id}&lift=${b01.id}&date=2026-12-15`));
    expect(lastReplyText()).toBe("這筆預約已經提早結束了，今天 12/13（日）是最後一天。");
    await send(postback("U1", `action=end-confirm&reservation=${endedEarly.id}&lift=${b01.id}`));
    expect(lastReplyText()).toBe("這筆預約已經提早結束了，今天 12/13（日）是最後一天。");
    await send(postback("U1", `action=cancel-confirm&reservation=${byManager.id}&lift=${c01.id}`));
    expect(lastReplyText()).toBe("這筆預約已被管理者取消（12/23（三）–12/24（四），共 2 天）。");
  });

  it("舊按鈕：預約已被管理者改派到別台（同一筆預約），回覆改派的原因，不結束", async () => {
    const a01 = await createLift("A-01", "一號車");
    const b05 = await createLift("B-05", "南廠五號", "南廠");
    const u1 = await activeUser("U1", "王小明");
    const r = await reserveRange("U1", a01.id, "2026-12-12", "2026-12-16");
    await send(menu("U1", "my-reservations"));
    const [end] = bubbles(lastReply())[0].buttons as { data: string }[];
    const moved = await rules.commands.reassignReservation(admin, r.id, b05.id);
    if (!moved.ok) throw new Error("setup failed");

    await send(postback("U1", end.data));

    expect(lastReplyText()).toMatch(/^提早結束失敗：/);
    expect(lastReplyText()).toContain("已被管理者改派到 南廠 SN-B-05");
    expect((await rules.queries.myReservations(u1.id, now))[0].reservation.activeRange).toEqual({ from: "2026-12-12", to: "2026-12-16" });
  });

  it("還沒開始的預約按舊的「結束」時，說明還沒開始、不能提早結束", async () => {
    const a01 = await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    const r = await reserveRange("U1", a01.id, "2026-12-15", "2026-12-16");

    await send(postback("U1", `action=end&reservation=${r.id}&lift=${a01.id}&date=2026-12-16`));

    expect(lastReplyText()).toMatch(/^提早結束失敗：預約還沒開始/);
  });
});

describe("預約收據上的「取消預約」", () => {
  /** 用聊天室預約（選廠區 → 預約 → 不用備註），回傳收據卡片上的按鈕 */
  async function reserveByChat(lineUserId: string, date: string, row = 0) {
    await pickSite(lineUserId, date);
    const book = rows(lastReply())[row].buttons[0] as { data: string };
    await send(postback(lineUserId, book.data));
    await send(postback(lineUserId, skipNoteButton().data));
    const [receipt] = bubbles(lastReply());
    if (!receipt) throw new Error("沒有收據");
    return receipt.buttons as { label: string; data: string; displayText?: string }[];
  }

  /** 收據上的「取消預約」按鈕 */
  async function receiptCancel(lineUserId: string, date: string, row = 0) {
    const button = (await reserveByChat(lineUserId, date, row)).find((b) => b.label === "取消預約");
    if (!button) throw new Error("收據上沒有「取消預約」");
    return button;
  }

  async function reservationOf(userId: number, date: string) {
    return (await rules.queries.myReservations(userId, now)).find((i) => i.reservation.startDate === date);
  }

  it("期限內的收據在「我的預約」下面附「取消預約」，帶這筆預約和當時的車", async () => {
    const a01 = await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");

    const buttons = await reserveByChat("U1", "2026-12-14");

    expect(buttons.map((b) => b.label)).toEqual(["我的預約", "同一段日期再預約一台", "取消預約"]);
    const mine = await reservationOf(u1.id, "2026-12-14");
    const params = new URLSearchParams(buttons[2].data);
    expect(params.get("action")).toBe("cancel");
    expect(params.get("reservation")).toBe(String(mine!.reservation.id));
    expect(params.get("lift")).toBe(String(a01.id));
    expect(buttons[2].displayText).toBe("取消預約 北廠 SN-A-01 · 12/14（一）");
  });

  it("預約當天的收據沒有「取消預約」按鈕", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");

    const buttons = await reserveByChat("U1", "2026-12-13");

    expect(buttons.map((b) => b.label)).toEqual(["我的預約", "同一段日期再預約一台"]);
  });

  it("按「取消預約」後先問「確定取消？」，還不取消；按「算了」也不會取消", async () => {
    await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    const cancel = await receiptCancel("U1", "2026-12-14");

    await send(postback("U1", cancel.data));

    expect(lastReply()).toEqual([expect.objectContaining({ type: "flex", altText: "確定取消 12/14（一） 北廠 SN-A-01 的預約？" })]);
    const [confirm, keep] = bubbles(lastReply())[0].buttons as { label: string; data: string }[];
    expect([confirm.label, keep.label]).toEqual(["確認", "算了"]);
    expect(await reservationOf(u1.id, "2026-12-14")).toBeDefined();

    await send(postback("U1", keep.data));

    expect(lastReplyText()).toContain("預約保留");
    expect(await reservationOf(u1.id, "2026-12-14")).toBeDefined();
  });

  it("確認後取消的是收據上那筆預約，其他預約保留，並寫入操作紀錄", async () => {
    const a01 = await createLift("A-01", "一號車");
    await createLift("A-02", "二號車");
    const u1 = await activeUser("U1", "王小明");
    const cancel = await receiptCancel("U1", "2026-12-14");
    await reserveByChat("U1", "2026-12-15", 1);
    const target = (await reservationOf(u1.id, "2026-12-14"))!.reservation;

    await send(postback("U1", cancel.data));
    const [confirm] = bubbles(lastReply())[0].buttons as { data: string }[];
    await send(postback("U1", confirm.data));

    expect(lastReplyText()).toContain("已取消預約");
    expect(lastReplyText()).toContain("12/14（一）");
    expect(await reservationOf(u1.id, "2026-12-14")).toBeUndefined();
    expect(await reservationOf(u1.id, "2026-12-15")).toBeDefined();
    expect((await rules.queries.listAuditLog())[0]).toEqual(
      expect.objectContaining({
        actor: { type: "user", userId: u1.id },
        channel: "chat",
        action: "reservation.cancelled",
        target: { type: "reservation", id: target.id },
        summary: expect.objectContaining({ startDate: "2026-12-14", endDate: "2026-12-14", liftId: a01.id }),
      }),
    );
  });

  it("舊收據：預約已經取消了，回覆原因，不問確認也不取消任何預約", async () => {
    await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    const cancel = await receiptCancel("U1", "2026-12-14");
    const r = (await reservationOf(u1.id, "2026-12-14"))!.reservation;
    await rules.commands.cancelReservation({ actor: { type: "user", userId: u1.id }, now }, r.id);
    // 同一天又重新預約了一筆（新的 id）
    await reserveByChat("U1", "2026-12-14");
    const logs = (await rules.queries.listAuditLog()).length;

    await send(postback("U1", cancel.data));

    expect(lastReplyText()).toBe("這筆預約已經取消了（12/14（一））。");
    expect(await reservationOf(u1.id, "2026-12-14")).toBeDefined();
    expect(await rules.queries.listAuditLog()).toHaveLength(logs);
  });

  it("舊收據：預約日期已經過了，回覆原因，不取消任何預約", async () => {
    await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    const cancel = await receiptCancel("U1", "2026-12-14");
    const later = new Date("2026-12-15T09:00:00+08:00");
    const tomorrow = createLineAdapter({ rules, client, channelSecret: SECRET, now: () => later });
    const logs = (await rules.queries.listAuditLog()).length;

    await tomorrow.handleEvent(postback("U1", cancel.data));

    expect(lastReplyText()).toBe("這筆預約已經結束了（12/14（一））。");
    expect(await rules.queries.listAuditLog()).toHaveLength(logs);
    expect((await rules.queries.dayStatus("2026-12-14"))[0].reservation?.userId).toBe(u1.id);
  });

  it("舊收據：到了預約當天才按，說明當天不能取消，不問確認", async () => {
    await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    const cancel = await receiptCancel("U1", "2026-12-14");
    const sameDay = createLineAdapter({ rules, client, channelSecret: SECRET, now: () => new Date("2026-12-14T08:00:00+08:00") });

    await sameDay.handleEvent(postback("U1", cancel.data));

    expect(lastReplyText()).toBe("取消失敗：預約當天不能取消，如需更改請聯絡管理者");
    expect((await rules.queries.dayStatus("2026-12-14"))[0].reservation?.userId).toBe(u1.id);
  });

  it("舊收據：預約已被改派到別台車（同一筆預約 id），回覆改派的原因，不取消", async () => {
    await createLift("A-01", "一號車");
    const b02 = await createLift("B-02", "南廠二號", "南廠");
    const u1 = await activeUser("U1", "王小明");
    const cancel = await receiptCancel("U1", "2026-12-14");
    const r = (await reservationOf(u1.id, "2026-12-14"))!.reservation;
    const moved = await rules.commands.reassignReservation(admin, r.id, b02.id);
    if (!moved.ok) throw new Error("setup failed");
    const logs = (await rules.queries.listAuditLog()).length;

    await send(postback("U1", cancel.data));

    expect(lastReplyText()).toContain("已被管理者改派到 南廠 SN-B-02");
    expect(lastReplyText()).toMatch(/^取消失敗：/);
    expect((await reservationOf(u1.id, "2026-12-14"))?.reservation).toEqual(expect.objectContaining({ id: r.id, liftId: b02.id }));
    expect(await rules.queries.listAuditLog()).toHaveLength(logs);
  });

  it("問「確定取消？」之後才被改派，再按「確認」也不取消", async () => {
    await createLift("A-01", "一號車");
    const b02 = await createLift("B-02", "南廠二號", "南廠");
    const u1 = await activeUser("U1", "王小明");
    const cancel = await receiptCancel("U1", "2026-12-14");
    await send(postback("U1", cancel.data));
    const [confirm] = bubbles(lastReply())[0].buttons as { data: string }[];
    const r = (await reservationOf(u1.id, "2026-12-14"))!.reservation;
    const moved = await rules.commands.reassignReservation(admin, r.id, b02.id);
    if (!moved.ok) throw new Error("setup failed");

    await send(postback("U1", confirm.data));

    expect(lastReplyText()).toContain("已被管理者改派到 南廠 SN-B-02");
    expect((await reservationOf(u1.id, "2026-12-14"))?.reservation.liftId).toBe(b02.id);
  });

  it("按「確認」後，在比對車子和實際取消之間被改派：不取消，回覆改派的原因", async () => {
    await createLift("A-01", "一號車");
    const b02 = await createLift("B-02", "南廠二號", "南廠");
    const u1 = await activeUser("U1", "王小明");
    const cancel = await receiptCancel("U1", "2026-12-14");
    await send(postback("U1", cancel.data));
    const [confirm] = bubbles(lastReply())[0].buttons as { data: string }[];
    const r = (await reservationOf(u1.id, "2026-12-14"))!.reservation;
    // 管理者剛好在 adapter 比對完、規則模組取消之前改派
    const racing: ReservationRules = {
      ...rules,
      commands: {
        ...rules.commands,
        async cancelReservation(...args) {
          const moved = await rules.commands.reassignReservation(admin, r.id, b02.id);
          if (!moved.ok) throw new Error("setup failed");
          return rules.commands.cancelReservation(...args);
        },
      },
    };
    const racingLine = createLineAdapter({ rules: racing, client, channelSecret: SECRET, now: () => now });

    await racingLine.handleEvent(postback("U1", confirm.data));

    expect(lastReplyText()).toContain("已被管理者改派到 南廠 SN-B-02");
    expect((await reservationOf(u1.id, "2026-12-14"))?.reservation).toEqual(expect.objectContaining({ id: r.id, liftId: b02.id }));
    expect((await rules.queries.listAuditLog()).filter((e) => e.action === "reservation.cancelled")).toHaveLength(0);
  });

  it("我的預約的「取消」→「確認」：車子沒被改派時照常取消", async () => {
    const a01 = await createLift("A-01", "一號車");
    const u1 = await activeUser("U1", "王小明");
    await rules.commands.reserve({ actor: { type: "user", userId: u1.id }, now }, { liftId: a01.id, startDate: "2026-12-14" , endDate: "2026-12-14" });
    await send(menu("U1", "my-reservations"));
    const cancelButton = bubbles(lastReply())[0].buttons.find((b) => b.label === "取消") as { data: string };
    await send(postback("U1", cancelButton.data));
    const [confirm] = bubbles(lastReply())[0].buttons as { data: string }[];

    await send(postback("U1", confirm.data));

    expect(await reservationOf(u1.id, "2026-12-14")).toBeUndefined();
    expect((await rules.queries.listAuditLog()).filter((e) => e.action === "reservation.cancelled")).toHaveLength(1);
  });
});

describe("維修中與除役", () => {
  it("選車卡片不列維修中和除役的車", async () => {
    await createLift("A-01", "一號車");
    const b01 = await createLift("B-01", "二號車");
    const c01 = await createLift("C-01", "三號車");
    await activeUser("U1", "王小明");
    await rules.commands.setLiftStatus(admin, b01.id, "maintenance");
    await rules.commands.setLiftStatus(admin, c01.id, "retired");

    await pickSite("U1", "2026-12-14");

    const cards = rows(lastReply());
    expect(cards).toHaveLength(1);
    expect(cards[0].texts).toEqual(expect.arrayContaining(["北廠 SN-A-01", "可預約"]));
  });

  it("按下舊卡片上維修中那台車的「預約」，回覆不能預約的原因", async () => {
    const a01 = await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await rules.commands.setLiftStatus(admin, a01.id, "maintenance");

    await send(postback("U1", `action=book&lift=${a01.id}&date=2026-12-14`));

    expect(lastReplyText()).toBe("預約失敗：自走車 北廠 SN-A-01 維修中，不能預約");
  });

  it("車被設成維修中時，推播給受影響的使用者，列出被取消的日期", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U1", "王小明");
    await activeUser("U2", "李小華");
    const asMing = { actor: { type: "user" as const, userId: ming.id }, now };
    await rules.commands.reserve(asMing, { liftId: a01.id, startDate: "2026-12-16", endDate: "2026-12-16" });
    await rules.commands.reserve(asMing, { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });
    const result = await rules.commands.setLiftStatus(admin, a01.id, "maintenance");
    if (!result.ok) throw new Error("setup failed");

    expect(await line.deliverNotifications(result.notifications)).toMatchObject({ delivered: 1, failed: 0 });

    const pushes = client.sent.filter((s) => s.kind === "push");
    expect(pushes).toEqual([{ kind: "push", to: "U1", messages: [expect.objectContaining({ type: "flex" })] }]);
    expect(pushes[0].messages[0]).toEqual(
      expect.objectContaining({ altText: "你預約的自走車 北廠 SN-A-01 進廠維修，12/14（一）、12/16（三），共 2 天的預約已被取消" }),
    );
    expect(bubbles(pushes[0].messages)[0].texts).toEqual(
      expect.arrayContaining(["預約已取消", "自走車進廠維修", "北廠 SN-A-01", "12/14（一）、12/16（三），共 2 天"]),
    );
  });

  it("車被除役時，推播說明車已除役", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U1", "王小明");
    await rules.commands.reserve({ actor: { type: "user", userId: ming.id }, now }, { liftId: a01.id, startDate: "2026-12-14" , endDate: "2026-12-14" });
    const result = await rules.commands.setLiftStatus(admin, a01.id, "retired");
    if (!result.ok) throw new Error("setup failed");

    await line.deliverNotifications(result.notifications);

    const pushes = client.sent.filter((s) => s.kind === "push");
    expect(pushes).toEqual([
      { kind: "push", to: "U1", messages: [expect.objectContaining({ type: "flex", altText: expect.stringContaining("北廠 SN-A-01 已除役") })] },
    ]);
    expect(bubbles(pushes[0].messages)[0].texts).toEqual(expect.arrayContaining(["自走車已除役", "12/14（一）"]));
  });
});

describe("撤銷未充電違規的推播", () => {
  it("推播給當事人：使用日、車、撤銷原因和使用日那個月目前的違規次數", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U2", "王小明");
    const worker = await activeUser("U1", "陳工務");
    await store.users.update(worker.id, { trade: "public_works" });
    const reserved = await rules.commands.adminReserve(admin, { userId: ming.id, liftId: a01.id, startDate: "2026-12-12", endDate: "2026-12-12" });
    if (!reserved.ok) throw new Error("setup failed");
    const reported = await rules.commands.reportUncharged(
      { actor: { type: "user", userId: worker.id }, channel: "chat", now },
      { liftId: a01.id, usageDate: "2026-12-12", userId: ming.id },
    );
    if (!reported.ok) throw new Error(`setup failed: ${reported.error.message}`);
    const result = await rules.commands.revokeUncharged(admin, reported.value.violation.id, { reason: "那天有充電" });
    if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
    client.sent.length = 0;

    expect(await line.deliverNotifications(result.notifications)).toMatchObject({ delivered: 1, failed: 0 });

    const pushes = client.sent.filter((s) => s.kind === "push");
    expect(pushes).toEqual([
      {
        kind: "push",
        to: "U2",
        messages: [expect.objectContaining({ type: "flex", altText: "12/12 使用的 北廠 SN-A-01 未充電違規已撤銷，12 月目前 0 次" })],
      },
    ]);
    expect(bubbles(pushes[0].messages)[0].texts).toEqual(
      expect.arrayContaining(["未充電違規已撤銷", "使用日", "12/12（六）", "自走車", "北廠 SN-A-01", "撤銷原因", "那天有充電", "12 月次數", "0 次"]),
    );
  });
});

describe("管理者取消與改派的推播", () => {
  it("管理者取消預約時，推播給預約的使用者本人，寫出日期和自走車", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U1", "王小明");
    await activeUser("U2", "李小華");
    const reserved = await rules.commands.reserve({ actor: { type: "user", userId: ming.id }, now }, { liftId: a01.id, startDate: "2026-12-14" , endDate: "2026-12-14" });
    if (!reserved.ok) throw new Error("setup failed");
    const result = await rules.commands.adminCancelReservation(admin, reserved.value.id);
    if (!result.ok) throw new Error("setup failed");

    expect(await line.deliverNotifications(result.notifications)).toMatchObject({ delivered: 1, failed: 0 });

    const pushes = client.sent.filter((s) => s.kind === "push");
    expect(pushes).toEqual([
      {
        kind: "push",
        to: "U1",
        messages: [expect.objectContaining({ type: "flex", altText: "管理者已取消你 12/14（一）的預約（北廠 SN-A-01）" })],
      },
    ]);
    expect(bubbles(pushes[0].messages)[0].texts).toEqual(
      expect.arrayContaining(["預約已被管理者取消", "12/14（一）", "北廠 SN-A-01"]),
    );
  });

  it("管理者改派預約時，推播給預約的使用者本人，寫出「原廠區 原序號 → 新廠區 新序號」", async () => {
    const a01 = await createLift("A-01", "一號車");
    const b02 = await createLift("B-02", "南廠二號", "南廠");
    const ming = await activeUser("U1", "王小明");
    const reserved = await rules.commands.reserve({ actor: { type: "user", userId: ming.id }, now }, { liftId: a01.id, startDate: "2026-12-14" , endDate: "2026-12-14" });
    if (!reserved.ok) throw new Error("setup failed");
    const result = await rules.commands.reassignReservation(admin, reserved.value.id, b02.id);
    if (!result.ok) throw new Error("setup failed");

    await line.deliverNotifications(result.notifications);

    const pushes = client.sent.filter((s) => s.kind === "push");
    expect(pushes).toEqual([
      {
        kind: "push",
        to: "U1",
        messages: [expect.objectContaining({ type: "flex", altText: "管理者已改派你 12/14（一）的預約：北廠 SN-A-01 → 南廠 SN-B-02" })],
      },
    ]);
    expect(bubbles(pushes[0].messages)[0].texts).toEqual(
      expect.arrayContaining(["預約已改派", "12/14（一）", "北廠 SN-A-01 → 南廠 SN-B-02", "南廠二號"]),
    );
  });
});

describe("一段日期的推播", () => {
  async function reserveRange(lineUserId: string, liftId: number, startDate: string, endDate: string) {
    const u = await rules.queries.findUserByLineUserId(lineUserId);
    const result = await rules.commands.adminReserve(admin, { userId: u!.id, liftId, startDate, endDate });
    if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
    return result.value;
  }

  const pushes = () => client.sent.filter((s) => s.kind === "push");

  it("管理者只取消其中幾天時，推播寫出是哪幾天和天數", async () => {
    const a01 = await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    const r = await reserveRange("U1", a01.id, "2026-12-14", "2026-12-18");
    const result = await rules.commands.adminCancelReservation(admin, r.id, { from: "2026-12-15", to: "2026-12-16" });
    if (!result.ok) throw new Error("setup failed");

    await line.deliverNotifications(result.notifications);

    expect(pushes()).toEqual([
      {
        kind: "push",
        to: "U1",
        messages: [expect.objectContaining({ type: "flex", altText: "管理者已取消你 12/15（二）–12/16（三），共 2 天的預約（北廠 SN-A-01）" })],
      },
    ]);
    expect(bubbles(pushes()[0].messages)[0].texts).toEqual(
      expect.arrayContaining(["預約已被管理者取消", "取消的日子", "12/15（二）–12/16（三），共 2 天", "北廠 SN-A-01"]),
    );
  });

  it("管理者跨廠區改派其中幾天時，推播寫出是哪幾天，以及「原廠區 原序號 → 新廠區 新序號」", async () => {
    const a03 = await createLift("A-03", "三號車", "北廠");
    const b05 = await createLift("B-05", "五號車", "南廠");
    await activeUser("U1", "王小明");
    const r = await reserveRange("U1", a03.id, "2026-12-14", "2026-12-18");
    const result = await rules.commands.reassignReservation(admin, r.id, b05.id, { from: "2026-12-16", to: "2026-12-18" });
    if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);

    await line.deliverNotifications(result.notifications);

    expect(pushes()).toEqual([
      {
        kind: "push",
        to: "U1",
        messages: [
          expect.objectContaining({ type: "flex", altText: "管理者已改派你 12/16（三）–12/18（五），共 3 天的預約：北廠 SN-A-03 → 南廠 SN-B-05" }),
        ],
      },
    ]);
    expect(bubbles(pushes()[0].messages)[0].texts).toEqual(
      expect.arrayContaining(["預約已改派", "改派的日子", "12/16（三）–12/18（五），共 3 天", "北廠 SN-A-03 → 南廠 SN-B-05"]),
    );
  });

  it("進行中的預約遇到車子設成維修中：推播寫出被取消的日子（今天起），過去的日子不算", async () => {
    const a01 = await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await reserveRange("U1", a01.id, "2026-12-11", "2026-12-16");
    const result = await rules.commands.setLiftStatus(admin, a01.id, "maintenance");
    if (!result.ok) throw new Error("setup failed");

    await line.deliverNotifications(result.notifications);

    expect(pushes()[0].messages[0]).toEqual(
      expect.objectContaining({ altText: "你預約的自走車 北廠 SN-A-01 進廠維修，12/13（日）–12/16（三），共 4 天的預約已被取消" }),
    );
    expect(bubbles(pushes()[0].messages)[0].texts).toEqual(
      expect.arrayContaining(["預約已取消", "取消的日子", "12/13（日）–12/16（三），共 4 天"]),
    );
  });
});

describe("報修", () => {
  /** 依序點「報修」→ 選廠區 → 選車，回傳選車時的回覆 */
  async function pickRepairLift(lineUserId: string, serialNumber: string, siteName = "北廠") {
    await send(menu(lineUserId, "repair"));
    const { id } = await site(siteName);
    const siteButton = quickReplies().find((b) => b.type === "postback" && new URLSearchParams(b.data).get("site") === String(id));
    if (!siteButton || siteButton.type !== "postback") throw new Error(`找不到廠區按鈕：${siteName}`);
    await send(postback(lineUserId, siteButton.data));
    const card = rows(lastReply()).find((c) => c.texts.includes(`${siteName} ${serialNumber}`));
    const liftButton = card?.buttons[0];
    if (!liftButton || liftButton.type !== "postback") throw new Error(`找不到報修按鈕：${serialNumber}`);
    await send(postback(lineUserId, liftButton.data));
    return lastReply();
  }

  it("點「報修」→ 選廠區 → 選車 → 輸入故障描述，建立待處理的報修並回覆確認", async () => {
    const a01 = await createLift("A-01", "一號車");
    await createLift("B-01", "二號車");
    await createLift("A-01", "南廠一號", "南廠", "SN-S-A-01");
    const ming = await activeUser("U1", "王小明");

    await send(menu("U1", "repair"));
    expect(lastReplyText()).toContain("報修：故障的自走車在哪個廠區？");
    expect(quickReplies().map((b) => b.label)).toEqual(["北廠（2 台）", "南廠（1 台）"]);

    await pickRepairLift("U1", "SN-A-01");
    expect(lastReplyText()).toContain("報修 北廠 SN-A-01");
    expect(quickReplies()).toEqual([expect.objectContaining({ type: "postback", label: "不報修了", data: "action=repair-cancel" })]);

    await send(text("U1", "  煞車沒反應  "));

    expect(lastReply()).toEqual([expect.objectContaining({ type: "flex", altText: "報修已送出：北廠 SN-A-01" })]);
    expect(bubbles(lastReply())[0].texts).toEqual(
      expect.arrayContaining(["報修已送出", "日期", "12/13（日）", "廠區", "北廠", "自走車", "SN-A-01", "故障描述", "煞車沒反應"]),
    );
    expect(await rules.queries.listRepairs()).toEqual([
      expect.objectContaining({ liftId: a01.id, reporterId: ming.id, description: "煞車沒反應", status: "open" }),
    ]);
    expect(client.sent.filter((s) => s.kind === "push")).toEqual([]);
  });

  it("選車時列出這個廠區每台未除役的自走車，維修中和已有人報修的車會標示出來", async () => {
    const a01 = await createLift("A-01", "一號車");
    const b01 = await createLift("B-01", "二號車");
    const c01 = await createLift("C-01", "三號車");
    const ming = await activeUser("U1", "王小明");
    await rules.commands.setLiftStatus(admin, b01.id, "maintenance");
    await rules.commands.setLiftStatus(admin, c01.id, "retired");
    await rules.commands.reportRepair({ actor: { type: "user", userId: ming.id }, now }, { liftId: a01.id, description: "異音" });

    await send(menu("U1", "repair"));
    await send(postback("U1", (quickReplies()[0] as { data: string }).data));

    expect(bubbles(lastReply())).toHaveLength(1);
    const cards = rows(lastReply());
    expect(cards.map((c) => c.texts[0])).toEqual(["北廠 SN-A-01", "北廠 SN-B-01"]);
    expect(cards[0].texts).toContain("已有人報修");
    expect(cards[1].texts).toContain("維修中");
    expect(cards[1].texts).not.toContain("已有人報修");
    expect(cards[0].buttons).toEqual([expect.objectContaining({ label: "報修", displayText: "報修 北廠 SN-A-01" })]);
  });

  it("故障描述必填：傳貼圖或空白時請他重新輸入，之後再傳文字仍會建立報修", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await pickRepairLift("U1", "SN-A-01");

    await send(sticker("U1"));
    expect(lastReplyText()).toContain("故障描述不能空白");
    expect(quickReplies()).toEqual([expect.objectContaining({ label: "不報修了" })]);
    await send(text("U1", "   "));
    expect(lastReplyText()).toContain("故障描述不能空白");
    expect(await rules.queries.listRepairs()).toEqual([]);

    await send(text("U1", "輪子卡住"));
    expect(lastReplyText()).toContain("報修已送出");
    expect((await rules.queries.listRepairs()).map((r) => r.description)).toEqual(["輪子卡住"]);
  });

  it("故障描述太長時說明原因，請他重新輸入", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await pickRepairLift("U1", "SN-A-01");

    await send(text("U1", "壞".repeat(501)));

    expect(lastReplyText()).toContain("故障描述最多 500 個字，請重新輸入故障描述");
    expect(quickReplies()).toEqual([expect.objectContaining({ label: "不報修了" })]);
    expect(await rules.queries.listRepairs()).toEqual([]);
  });

  it("按「不報修了」或改點別的選單後，之後的文字不會變成報修", async () => {
    await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");

    await pickRepairLift("U1", "SN-A-01");
    await send(postback("U1", "action=repair-cancel"));
    expect(lastReplyText()).toBe("已取消報修。");
    await send(text("U1", "煞車沒反應"));
    expect(lastReplyText()).toContain("請使用下方選單操作");

    await pickRepairLift("U1", "SN-A-01");
    await send(menu("U1", "my-reservations"));
    await send(text("U1", "煞車沒反應"));
    expect(lastReplyText()).toContain("請使用下方選單操作");

    expect(await rules.queries.listRepairs()).toEqual([]);
  });

  it("選車之後車被除役時，輸入描述會回覆失敗原因，不建立報修", async () => {
    const a01 = await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await pickRepairLift("U1", "SN-A-01");
    await rules.commands.setLiftStatus(admin, a01.id, "retired");

    await send(text("U1", "煞車沒反應"));

    expect(lastReplyText()).toBe("報修失敗：自走車 北廠 SN-A-01 已除役，不能報修");
    expect(await rules.queries.listRepairs()).toEqual([]);
    // 失敗後不再把文字當成故障描述
    await send(text("U1", "煞車沒反應"));
    expect(lastReplyText()).toContain("請使用下方選單操作");
  });

  it("報修按鈕的車已經除役或內容被竄改時，請他重新選擇", async () => {
    const a01 = await createLift("A-01", "一號車");
    await activeUser("U1", "王小明");
    await rules.commands.setLiftStatus(admin, a01.id, "retired");

    await send(postback("U1", `action=repair-lift&lift=${a01.id}`));
    expect(lastReplyText()).toContain("找不到這台自走車，或它已經除役");
    await send(postback("U1", "action=repair-lift&lift=abc"));
    expect(lastReplyText()).toContain("找不到這台自走車，或它已經除役");
    await send(postback("U1", "action=repair-site&site=999"));
    expect(lastReplyText()).toContain("這個廠區目前沒有自走車");
  });

  it("系統裡還沒有自走車時，說明目前沒有自走車可以報修", async () => {
    await activeUser("U1", "王小明");

    await send(menu("U1", "repair"));

    expect(lastReplyText()).toBe("目前沒有自走車可以報修。");
  });

  it("已停用的使用者點「報修」或按舊的報修按鈕時，回覆帳號已停用，不建立報修", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U1", "王小明");
    await pickRepairLift("U1", "SN-A-01");
    await store.users.update(ming.id, { status: "disabled" });

    await send(text("U1", "煞車沒反應"));
    expect(lastReplyText()).toContain("你的帳號已停用");
    await send(menu("U1", "repair"));
    expect(lastReplyText()).toContain("你的帳號已停用");
    await send(postback("U1", `action=repair-lift&lift=${a01.id}`));
    expect(lastReplyText()).toContain("你的帳號已停用");

    expect(await rules.queries.listRepairs()).toEqual([]);
  });

  it("選車卡片上，有待處理報修的車標示「已有人報修」，但仍然有「預約」按鈕", async () => {
    const a01 = await createLift("A-01", "一號車");
    await createLift("B-01", "二號車");
    const ming = await activeUser("U1", "王小明");
    await rules.commands.reportRepair({ actor: { type: "user", userId: ming.id }, now }, { liftId: a01.id, description: "異音" });

    await pickSite("U1", "2026-12-14");

    const cards = rows(lastReply());
    expect(cards[0].texts).toEqual(expect.arrayContaining(["北廠 SN-A-01", "已有人報修"]));
    expect(cards[0].buttons).toEqual([expect.objectContaining({ label: "預約" })]);
    expect(cards[1].texts).not.toContain("已有人報修");
  });

  it("管理者處理報修後，卡片上不再標示，也不推播給報修的人", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U1", "王小明");
    const reported = await rules.commands.reportRepair({ actor: { type: "user", userId: ming.id }, now }, { liftId: a01.id, description: "異音" });
    if (!reported.ok) throw new Error("setup failed");

    const resolved = await rules.commands.resolveRepair(admin, reported.value.id, { resolution: "已更換軸承" });
    if (!resolved.ok) throw new Error("setup failed");
    await line.deliverNotifications(resolved.notifications);
    await pickSite("U1", "2026-12-14");

    expect(rows(lastReply())[0].texts).not.toContain("已有人報修");
    expect(client.sent.filter((s) => s.kind === "push")).toEqual([]);
  });
});

describe("未充電回報", () => {
  /** 已啟用、工種是工務的使用者 */
  async function worker(lineUserId: string, name: string) {
    const u = await activeUser(lineUserId, name);
    return (await store.users.update(u.id, { trade: "public_works" }))!;
  }

  async function reserveFor(userId: number, liftId: number, date: string) {
    const result = await rules.commands.adminReserve(admin, { userId, liftId, startDate: date, endDate: date });
    if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
    return result.value;
  }

  /** 依序點「報修」→「未充電回報」→ 選廠區，回傳選車列表的每一列 */
  async function pickUnchargedSite(lineUserId: string, siteName = "北廠") {
    await send(menu(lineUserId, "repair"));
    await send(postback(lineUserId, "action=uncharged"));
    const { id } = await site(siteName);
    const siteButton = quickReplies().find((b) => b.type === "postback" && new URLSearchParams(b.data).get("site") === String(id));
    if (!siteButton || siteButton.type !== "postback") throw new Error(`找不到廠區按鈕：${siteName}`);
    await send(postback(lineUserId, siteButton.data));
    return rows(lastReply());
  }

  /** 選車列表上按某台車的「未充電」，回傳確認卡 */
  async function pickUnchargedLift(lineUserId: string, serialNumber: string, siteName = "北廠") {
    const card = (await pickUnchargedSite(lineUserId, siteName)).find((c) => c.texts.includes(`${siteName} ${serialNumber}`));
    const button = card?.buttons[0];
    if (!button || button.type !== "postback") throw new Error(`找不到未充電按鈕：${serialNumber}`);
    await send(postback(lineUserId, button.data));
    return bubbles(lastReply())[0];
  }

  function confirmButton(card: ReturnType<typeof bubbles>[number]) {
    const button = card.buttons.find((b) => b.label === "確認");
    if (!button || button.type !== "postback") throw new Error("找不到確認按鈕");
    return button.data;
  }

  it("工務人員和管理者以上的人按「報修」先選故障報修或未充電回報；其他人照舊直接進故障報修", async () => {
    await createLift("A-01", "一號車");
    await worker("U1", "陳工務");
    const manager = await activeUser("U2", "林經理");
    await store.users.update(manager.id, { role: "manager" });
    await activeUser("U3", "王小明");

    for (const id of ["U1", "U2"]) {
      await send(menu(id, "repair"));
      expect(lastReplyText()).toBe("要回報什麼？");
      expect(quickReplies().map((b) => b.label)).toEqual(["故障報修", "未充電回報"]);
    }
    await send(postback("U1", "action=repair-fault"));
    expect(lastReplyText()).toContain("報修：故障的自走車在哪個廠區？");

    await send(menu("U3", "repair"));
    expect(lastReplyText()).toContain("報修：故障的自走車在哪個廠區？");
  });

  it("選廠區只列有可以回報的車的廠區；選車列出有車號、沒有除役的車（維修中的也列），各附「未充電」按鈕", async () => {
    await createLift("A-01", "一號車");
    const b01 = await createLift("B-01", "二號車");
    const c01 = await createLift("C-01", "三號車");
    await createLift(null, "新車");
    const gone = await createLift("S-01", "南廠車", "南廠");
    await createLift(null, "南廠新車", "南廠");
    await rules.commands.setLiftStatus(admin, b01.id, "maintenance");
    await rules.commands.setLiftStatus(admin, c01.id, "retired");
    await rules.commands.setLiftStatus(admin, gone.id, "retired");
    await worker("U1", "陳工務");

    await send(menu("U1", "repair"));
    await send(postback("U1", "action=uncharged"));
    expect(lastReplyText()).toContain("未充電回報：沒充電的自走車在哪個廠區？");
    expect(quickReplies().map((b) => b.label)).toEqual(["北廠（2 台）"]);

    const cards = await pickUnchargedSite("U1");
    expect(cards.map((c) => c.texts[0])).toEqual(["北廠 SN-A-01", "北廠 SN-B-01"]);
    expect(cards[1].texts).toContain("維修中");
    expect(cards[0].buttons).toEqual([expect.objectContaining({ label: "未充電", displayText: "未充電 北廠 SN-A-01" })]);
  });

  it("確認卡列出車、使用日和會被記違規的使用者；按確認後回覆已記錄，並推播當事人本月第幾次", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U2", "王小明");
    await worker("U1", "陳工務");
    await reserveFor(ming.id, a01.id, "2026-12-12");
    client.sent.length = 0;

    const card = await pickUnchargedLift("U1", "SN-A-01");
    expect(card.texts).toEqual(expect.arrayContaining(["確認未充電回報", "自走車", "北廠 SN-A-01", "使用日", "12/12（六）", "使用者", "王小明"]));
    expect(card.buttons.map((b) => b.label)).toEqual(["確認", "不回報了"]);

    await send(postback("U1", confirmButton(card)));

    expect(lastReplyText()).toBe("已記錄。\n12/12（六）使用的 北廠 SN-A-01 未充電，已記給 王小明。");
    const pushes = client.sent.filter((s) => s.kind === "push");
    expect(pushes).toEqual([
      expect.objectContaining({ to: "U2", messages: [expect.objectContaining({ type: "flex", altText: "12/12 使用的 北廠 SN-A-01 未充電，本月第 1 次" })] }),
    ]);
    expect(await store.unchargedViolations.list()).toEqual([expect.objectContaining({ liftId: a01.id, usageDate: "2026-12-12", userId: ming.id })]);
  });

  it("選車列表上，最近使用日已經有人回報的車標成「已回報」", async () => {
    const a01 = await createLift("A-01", "一號車");
    await createLift("B-01", "二號車");
    const ming = await activeUser("U2", "王小明");
    await worker("U1", "陳工務");
    await reserveFor(ming.id, a01.id, "2026-12-12");
    await send(postback("U1", confirmButton(await pickUnchargedLift("U1", "SN-A-01"))));

    const cards = await pickUnchargedSite("U1");

    expect(cards[0].texts).toContain("已回報");
    expect(cards[1].texts).not.toContain("已回報");
  });

  it("最近 14 天沒有人預約這台車：回覆無法記違規", async () => {
    await createLift("A-01", "一號車");
    await worker("U1", "陳工務");

    await pickUnchargedLift("U1", "SN-A-01");

    expect(lastReplyText()).toBe("最近 14 天沒有使用紀錄，無法記違規");
  });

  it("按「不回報了」：不記違規", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U2", "王小明");
    await worker("U1", "陳工務");
    await reserveFor(ming.id, a01.id, "2026-12-12");
    await pickUnchargedLift("U1", "SN-A-01");

    await send(postback("U1", "action=uncharged-cancel"));

    expect(lastReplyText()).toBe("好的，不回報了。");
    expect(await store.unchargedViolations.list()).toEqual([]);
  });

  it("確認卡出現後被別人先回報：按確認回覆今天已經有人回報；預約被取消：回覆資料已變動，請重新回報", async () => {
    const a01 = await createLift("A-01", "一號車");
    const b01 = await createLift("B-01", "二號車");
    const ming = await activeUser("U2", "王小明");
    await worker("U1", "陳工務");
    await worker("U3", "張工務");
    await reserveFor(ming.id, a01.id, "2026-12-12");
    const r = await reserveFor(ming.id, b01.id, "2026-12-12");

    const first = await pickUnchargedLift("U1", "SN-A-01");
    await send(postback("U3", confirmButton(await pickUnchargedLift("U3", "SN-A-01"))));
    await send(postback("U1", confirmButton(first)));
    expect(lastReplyText()).toBe("這台車今天已經有人回報未充電");

    const second = await pickUnchargedLift("U1", "SN-B-01");
    await rules.commands.adminCancelReservation(admin, r.id);
    await send(postback("U1", confirmButton(second)));
    expect(lastReplyText()).toBe("資料已變動，請重新回報");

    expect((await store.unchargedViolations.list()).map((v) => v.liftId)).toEqual([a01.id]);
  });

  it("今天回報過的車：記給的人預約被取消後仍標「已回報」，點選和按舊的確認卡都回覆今天已經有人回報", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U2", "王小明");
    const hua = await activeUser("U4", "李小華");
    await worker("U1", "陳工務");
    await reserveFor(hua.id, a01.id, "2026-12-12");
    const oldCard = await pickUnchargedLift("U1", "SN-A-01");
    const today = await reserveFor(ming.id, a01.id, "2026-12-13");
    await send(postback("U1", buttonData(await pickUnchargedLift("U1", "SN-A-01"), "記給 王小明")));
    expect(lastReplyText()).toContain("已記給 王小明");
    await rules.commands.adminCancelReservation(admin, today.id);

    expect((await pickUnchargedSite("U1"))[0].texts).toContain("已回報");
    await pickUnchargedLift("U1", "SN-A-01");
    expect(lastReplyText()).toBe("這台車今天已經有人回報未充電");
    // 舊的確認卡上是 12/12 的李小華，正好是現在的最近使用日
    await send(postback("U1", confirmButton(oldCard)));
    expect(lastReplyText()).toBe("這台車今天已經有人回報未充電");

    expect((await store.unchargedViolations.list()).map((v) => v.userId)).toEqual([ming.id]);
  });

  it("不是今天回報、但最近使用日已經有人回報：照舊標「已回報」，點選和按舊的確認卡都回覆已有人回報", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U2", "王小明");
    await worker("U1", "陳工務");
    await reserveFor(ming.id, a01.id, "2026-12-12");
    const card = await pickUnchargedLift("U1", "SN-A-01");
    await send(postback("U1", confirmButton(card)));
    line = createLineAdapter({ rules, client, channelSecret: SECRET, now: () => new Date("2026-12-14T09:00:00+08:00") });

    expect((await pickUnchargedSite("U1"))[0].texts).toContain("已回報");
    await pickUnchargedLift("U1", "SN-A-01");
    expect(lastReplyText()).toBe("已有人回報");
    await send(postback("U1", confirmButton(card)));
    expect(lastReplyText()).toBe("已有人回報");

    expect(await store.unchargedViolations.list()).toHaveLength(1);
  });

  it("F20-12346 的情境：回報後以「記錯人」撤銷，「已回報」消失，同一天在 LINE 再回報同一台車並成立", async () => {
    const lift = await createLift("F20-12346", "20 米車");
    const ming = await activeUser("U2", "王小明");
    await worker("U1", "陳工務");
    await reserveFor(ming.id, lift.id, "2026-12-22");
    const at = (iso: string) => {
      line = createLineAdapter({ rules, client, channelSecret: SECRET, now: () => new Date(iso) });
    };
    at("2026-12-22T23:08:00+08:00");
    await send(postback("U1", confirmButton(await pickUnchargedLift("U1", "SN-F20-12346"))));
    expect((await pickUnchargedSite("U1"))[0].texts).toContain("已回報");
    const [first] = await store.unchargedViolations.list();

    const revoked = await rules.commands.revokeUncharged({ ...admin, now: new Date("2026-12-22T23:13:00+08:00") }, first.id, { reason: "記錯人" });
    if (!revoked.ok) throw new Error(revoked.error.message);
    client.sent.length = 0;

    at("2026-12-22T23:15:00+08:00");
    expect((await pickUnchargedSite("U1"))[0].texts).not.toContain("已回報");
    await send(postback("U1", confirmButton(await pickUnchargedLift("U1", "SN-F20-12346"))));

    expect(lastReplyText()).toBe("已記錄。\n12/22（二）使用的 北廠 SN-F20-12346 未充電，已記給 王小明。");
    expect(client.sent.filter((s) => s.kind === "push")).toEqual([
      expect.objectContaining({ to: "U2", messages: [expect.objectContaining({ altText: "12/22 使用的 北廠 SN-F20-12346 未充電，本月第 1 次" })] }),
    ]);
    expect((await store.unchargedViolations.list()).map((v) => [v.usageDate, v.userId, v.revokeReason])).toEqual([
      ["2026-12-22", ming.id, "記錯人"],
      ["2026-12-22", ming.id, null],
    ]);
  });

  /** A-01 今天（12/13）是王小明（U2）、前一個使用日 12/12 是李小華（U4）；U1 是工務 */
  async function twoCandidates(names: { today?: string; previous?: string } = {}) {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U2", names.today ?? "王小明");
    const hua = await activeUser("U4", names.previous ?? "李小華");
    await worker("U1", "陳工務");
    await reserveFor(hua.id, a01.id, "2026-12-12");
    await reserveFor(ming.id, a01.id, "2026-12-13");
    client.sent.length = 0;
    return { a01, ming, hua };
  }

  /** 確認卡上文字開頭是 prefix 的按鈕的 data */
  function buttonData(card: ReturnType<typeof bubbles>[number], prefix: string) {
    const button = card.buttons.find((b) => b.label.startsWith(prefix));
    if (!button || button.type !== "postback") throw new Error(`找不到按鈕：${prefix}`);
    return button.data;
  }

  const pushed = () => client.sent.flatMap((s) => (s.kind === "push" ? [[s.to, s.messages.map((m) => (m.type === "flex" ? m.altText : m.text))]] : []));

  it("今天和前一個使用日是不同人：一張卡列出車和兩個人的使用日與名字，按鈕是記給兩個人和不回報了，兩個人的按鈕樣式相同", async () => {
    await twoCandidates();

    const card = await pickUnchargedLift("U1", "SN-A-01");

    expect(lastReply()).toHaveLength(1);
    expect(card.texts).toEqual(expect.arrayContaining(["北廠 SN-A-01", "12/13（日）今天", "王小明", "12/12（六）", "李小華"]));
    expect(card.texts).not.toContain("已有人回報");
    expect(card.buttons.map((b) => b.label)).toEqual(["記給 王小明（今天 12/13）", "記給 李小華（12/12）", "不回報了"]);
    const [today, previous] = flatten((lastReply()[0] as FlexMessage).contents).filter((p): p is FlexButton => p.type === "button");
    expect({ ...today, action: null }).toEqual({ ...previous, action: null });
    expect(await store.unchargedViolations.list()).toEqual([]);
  });

  it("按下前一個使用日的人名：直接成立，回覆已記給他，並只推播給他", async () => {
    const { hua } = await twoCandidates();

    await send(postback("U1", buttonData(await pickUnchargedLift("U1", "SN-A-01"), "記給 李小華")));

    expect(lastReplyText()).toBe("已記錄。\n12/12（六）使用的 北廠 SN-A-01 未充電，已記給 李小華。");
    expect(pushed()).toEqual([["U4", ["12/12 使用的 北廠 SN-A-01 未充電，本月第 1 次"]]]);
    expect((await store.unchargedViolations.list()).map((v) => [v.usageDate, v.userId])).toEqual([["2026-12-12", hua.id]]);
  });

  it("按下今天的人名：直接成立，回覆已記給他，並只推播給他", async () => {
    const { ming } = await twoCandidates();

    await send(postback("U1", buttonData(await pickUnchargedLift("U1", "SN-A-01"), "記給 王小明")));

    expect(lastReplyText()).toBe("已記錄。\n12/13（日）使用的 北廠 SN-A-01 未充電，已記給 王小明。");
    expect(pushed()).toEqual([["U2", ["12/13 使用的 北廠 SN-A-01 未充電，本月第 1 次"]]]);
    expect((await store.unchargedViolations.list()).map((v) => [v.usageDate, v.userId])).toEqual([["2026-12-13", ming.id]]);
  });

  it("前一個使用日已有人回報：車不標「已回報」，卡片標「已有人回報」、沒有他的按鈕；用舊卡片選他被拒絕，選今天的人成立", async () => {
    const a01 = await createLift("A-01", "一號車");
    const hua = await activeUser("U4", "李小華");
    const ming = await activeUser("U2", "王小明");
    await worker("U1", "陳工務");
    await reserveFor(hua.id, a01.id, "2026-12-12");
    line = createLineAdapter({ rules, client, channelSecret: SECRET, now: () => new Date("2026-12-12T20:00:00+08:00") });
    const oldCard = await pickUnchargedLift("U1", "SN-A-01");
    await send(postback("U1", confirmButton(oldCard)));
    await reserveFor(ming.id, a01.id, "2026-12-13");
    line = createLineAdapter({ rules, client, channelSecret: SECRET, now: () => now });

    expect((await pickUnchargedSite("U1"))[0].texts).not.toContain("已回報");
    const card = await pickUnchargedLift("U1", "SN-A-01");
    expect(card.texts).toEqual(expect.arrayContaining(["王小明", "李小華", "已有人回報"]));
    expect(card.buttons.map((b) => b.label)).toEqual(["記給 王小明（今天 12/13）", "不回報了"]);

    await send(postback("U1", confirmButton(oldCard)));
    expect(lastReplyText()).toBe("已有人回報");
    await send(postback("U1", buttonData(card, "記給 王小明")));
    expect(lastReplyText()).toContain("已記給 王小明");
    expect((await store.unchargedViolations.list()).map((v) => v.userId)).toEqual([hua.id, ming.id]);
  });

  it("前一個使用日也是今天的使用者：確認卡和按鈕和原本一樣，只有「確認」和「不回報了」", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U2", "王小明");
    await worker("U1", "陳工務");
    await reserveFor(ming.id, a01.id, "2026-12-12");
    await reserveFor(ming.id, a01.id, "2026-12-13");

    const card = await pickUnchargedLift("U1", "SN-A-01");

    expect(card.texts).toEqual(expect.arrayContaining(["確認未充電回報", "使用日", "12/13（日）", "使用者", "王小明"]));
    expect(card.buttons.map((b) => b.label)).toEqual(["確認", "不回報了"]);
  });

  it("名字太長：按鈕截短名字、保留日期，卡片內文顯示完整名字", async () => {
    const today = "王".repeat(50);
    const previous = "Alexander Christopher Montgomery";
    await twoCandidates({ today, previous });

    const card = await pickUnchargedLift("U1", "SN-A-01");

    expect(card.texts).toEqual(expect.arrayContaining([today, previous]));
    const labels = card.buttons.map((b) => b.label);
    expect(labels).toEqual(["記給 王王王王…（今天 12/13）", "記給 Alexander Chri…（12/12）", "不回報了"]);
    for (const label of labels) expect([...label].length).toBeLessThanOrEqual(40);
  });

  it("部署前發出的確認卡仍然可以按：上面的人是候選人之一就成立，不是就回覆資料已變動", async () => {
    const { a01, ming, hua } = await twoCandidates();
    // 部署前確認按鈕的資料格式
    const old = (date: string, userId: number) => send(postback("U1", `action=uncharged-confirm&lift=${a01.id}&date=${date}&user=${userId}`));

    await old("2026-12-12", ming.id);
    expect(lastReplyText()).toBe("資料已變動，請重新回報");
    expect(await store.unchargedViolations.list()).toEqual([]);

    await old("2026-12-12", hua.id);
    expect(lastReplyText()).toContain("已記給 李小華");
  });

  it("跨月回報（1/1 選 12/31 的使用者）：推播的次數標上使用日的月份，不寫成「本月」", async () => {
    const hua = await activeUser("U4", "李小華");
    const ming = await activeUser("U2", "王小明");
    await worker("U1", "陳工務");
    for (const [i, date] of ["2026-12-10", "2026-12-11"].entries()) {
      await reserveFor(hua.id, (await createLift(`B-0${i + 1}`, "其他車")).id, date);
      await send(postback("U1", confirmButton(await pickUnchargedLift("U1", `SN-B-0${i + 1}`))));
    }
    const a01 = await createLift("A-01", "一號車");
    await reserveFor(hua.id, a01.id, "2026-12-31");
    await reserveFor(ming.id, a01.id, "2027-01-01");
    line = createLineAdapter({ rules, client, channelSecret: SECRET, now: () => new Date("2027-01-01T08:00:00+08:00") });
    client.sent.length = 0;

    await send(postback("U1", buttonData(await pickUnchargedLift("U1", "SN-A-01"), "記給 李小華")));

    expect(pushed()).toEqual([["U4", ["12/31 使用的 北廠 SN-A-01 未充電，12 月第 3 次，12 月已達 3 次"]]]);
    const [push] = client.sent.flatMap((s) => (s.kind === "push" ? [s] : []));
    const { texts } = bubbles(push.messages)[0];
    expect(texts).toEqual(expect.arrayContaining(["12 月次數", "第 3 次", "12 月已達 3 次"]));
    expect(texts.join()).not.toContain("本月");
  });

  it("兩個人看著同一張卡選了不同的人：只成立先按的，另一個回覆今天已經有人回報", async () => {
    const { ming } = await twoCandidates();
    await worker("U3", "張工務");
    const mine = await pickUnchargedLift("U1", "SN-A-01");
    const theirs = await pickUnchargedLift("U3", "SN-A-01");

    await send(postback("U1", buttonData(mine, "記給 王小明")));
    await send(postback("U3", buttonData(theirs, "記給 李小華")));

    expect(lastReplyText()).toBe("這台車今天已經有人回報未充電");
    expect((await store.unchargedViolations.list()).map((v) => v.userId)).toEqual([ming.id]);
  });

  it("工種不是工務的一般使用者用舊按鈕或直接送出未充電回報：拒絕，不記違規", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U2", "王小明");
    await activeUser("U3", "李小華");
    await reserveFor(ming.id, a01.id, "2026-12-12");

    await send(postback("U3", "action=uncharged"));
    expect(lastReplyText()).toBe("只有工種是工務的人或管理者可以做未充電回報");
    await send(postback("U3", `action=uncharged-lift&lift=${a01.id}`));
    expect(lastReplyText()).toBe("只有工種是工務的人或管理者可以做未充電回報");
    await send(postback("U3", `action=uncharged-confirm&lift=${a01.id}&date=2026-12-12&user=${ming.id}`));
    expect(lastReplyText()).toBe("只有工種是工務的人或管理者可以做未充電回報");

    expect(await store.unchargedViolations.list()).toEqual([]);
  });

  it("當事人已停用：違規照樣成立，但不推播給他", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U2", "王小明");
    await worker("U1", "陳工務");
    await reserveFor(ming.id, a01.id, "2026-12-12");
    await rules.commands.disableUser(admin, ming.id);
    client.sent.length = 0;

    await send(postback("U1", confirmButton(await pickUnchargedLift("U1", "SN-A-01"))));

    expect(lastReplyText()).toContain("已記錄");
    expect(client.sent.filter((s) => s.kind === "push")).toEqual([]);
    expect(await store.unchargedViolations.list()).toHaveLength(1);
  });

  it("當月第 3 次：只推播給當事人，內容加上「本月已達 3 次」；管理者、最高管理者不會收到", async () => {
    const pushesOf = () => client.sent.flatMap((s) => (s.kind === "push" ? [s] : []));
    const ming = await activeUser("U2", "王小明");
    await worker("U1", "陳工務");
    const manager = await activeUser("U5", "陳經理");
    await store.users.update(manager.id, { role: "manager" });
    const boss = await activeUser("U6", "林總");
    await store.users.update(boss.id, { role: "super_manager" });
    for (const [i, date] of ["2026-12-10", "2026-12-11", "2026-12-12"].entries()) {
      const l = await createLift(`A-0${i + 1}`, `${i + 1} 號車`);
      await reserveFor(ming.id, l.id, date);
    }
    await send(postback("U1", confirmButton(await pickUnchargedLift("U1", "SN-A-01"))));
    await send(postback("U1", confirmButton(await pickUnchargedLift("U1", "SN-A-02"))));
    expect(pushesOf().map((s) => s.to)).toEqual(["U2", "U2"]);
    expect(bubbles(pushesOf()[1].messages)[0].texts).not.toContain("本月已達 3 次");
    client.sent.length = 0;

    await send(postback("U1", confirmButton(await pickUnchargedLift("U1", "SN-A-03"))));

    const pushes = pushesOf();
    expect(pushes.map((s) => [s.to, s.messages.map((m) => (m.type === "flex" ? m.altText : m.text))])).toEqual([
      ["U2", ["12/12 使用的 北廠 SN-A-03 未充電，本月第 3 次，本月已達 3 次"]],
    ]);
    expect(bubbles(pushes[0].messages)[0].texts).toEqual(expect.arrayContaining(["本月次數", "第 3 次", "本月已達 3 次"]));
  });
});

describe("車號與出廠序號", () => {
  it("推播以出廠序號稱呼自走車，不顯示車號", async () => {
    const a01 = await createLift("CODE-1", "一號車", "北廠", "19827");
    const south = await createLift("CODE-2", "五號車", "南廠", "20311");
    const ming = await activeUser("U1", "王小明");
    const reserved = await rules.commands.reserve({ actor: { type: "user", userId: ming.id }, now }, { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });
    if (!reserved.ok) throw new Error("setup failed");

    const reassigned = await rules.commands.reassignReservation(admin, reserved.value.id, south.id);
    if (!reassigned.ok) throw new Error("setup failed");
    await line.deliverNotifications(reassigned.notifications);
    const moved = await rules.commands.moveLift(admin, south.id, { siteId: a01.siteId, confirmed: true });
    if (!moved.ok) throw new Error("setup failed");
    await line.deliverNotifications(moved.notifications);

    const pushes = client.sent.filter((s) => s.kind === "push");
    expect(pushes).toHaveLength(2);
    expect(pushes.map((p) => p.messages[0])).toEqual([
      expect.objectContaining({ altText: "管理者已改派你 12/14（一）的預約：北廠 19827 → 南廠 20311" }),
      expect.objectContaining({ altText: expect.stringContaining("南廠 20311") }),
    ]);
    expect(JSON.stringify(pushes)).not.toContain("CODE-");
  });

  it("車換廠區時，推播給受影響的使用者：以原本的廠區和出廠序號稱呼，說明換了廠區、列出被取消的日子", async () => {
    const a01 = await createLift("A-01", "一號車");
    const south = await site("南廠");
    const ming = await activeUser("U1", "王小明");
    await rules.commands.reserve({ actor: { type: "user", userId: ming.id }, now }, { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-15" });
    const result = await rules.commands.moveLift(admin, a01.id, { siteId: south.id, confirmed: true });
    if (!result.ok) throw new Error("setup failed");

    expect(await line.deliverNotifications(result.notifications)).toMatchObject({ delivered: 1, failed: 0 });

    const [push] = client.sent.filter((s) => s.kind === "push");
    expect(push.messages[0]).toEqual(
      expect.objectContaining({ altText: "你預約的自走車 北廠 SN-A-01 換到別的廠區，12/14（一）–12/15（二），共 2 天的預約已被取消" }),
    );
    expect(bubbles(push.messages)[0].texts).toEqual(expect.arrayContaining(["預約已取消", "自走車換到別的廠區", "北廠 SN-A-01"]));
  });

  it("選車卡片不列進場檢查中（還沒有車號）的車", async () => {
    await createLift("A-01", "一號車");
    await createLift(null, "新車");
    await activeUser("U1", "王小明");

    await pickSite("U1", "2026-12-14");

    expect(rows(lastReply()).map((c) => c.texts[0])).toEqual(["北廠 SN-A-01"]);
  });

  it("報修選廠區和選車都不列進場檢查中的車；廠區只剩進場檢查中的車時不列這個廠區", async () => {
    await createLift("A-01", "一號車");
    await createLift(null, "新車");
    await createLift(null, "南廠新車", "南廠");
    await activeUser("U1", "王小明");

    await send(menu("U1", "repair"));
    expect(quickReplies().map((b) => b.label)).toEqual(["北廠（1 台）"]);
    await send(postback("U1", (quickReplies()[0] as { data: string }).data));

    expect(rows(lastReply()).map((c) => c.texts[0])).toEqual(["北廠 SN-A-01"]);
  });

  it("我的預約用車子的出廠序號稱呼，不顯示車號", async () => {
    const a01 = await createLift("A-01", "一號車");
    const ming = await activeUser("U1", "王小明");
    await rules.commands.reserve({ actor: { type: "user", userId: ming.id }, now }, { liftId: a01.id, startDate: "2026-12-14", endDate: "2026-12-14" });
    await rules.commands.updateLift(admin, a01.id, { name: "一號車", note: "", code: "A-99" });

    await send(menu("U1", "my-reservations"));

    expect(bubbles(lastReply())[0].texts).toContain("北廠 SN-A-01");
    expect(JSON.stringify(lastReply())).not.toContain("A-99");
  });
});

describe("收據上的「同一段日期再預約一台」", () => {
  /** 在聊天室預約這個廠區第一台可以預約的車，回傳收據上的「同一段日期再預約一台」按鈕 */
  async function reserveAndGetAnother(lineUserId: string, start: string, end: string, siteName = "北廠") {
    await pickSite(lineUserId, start, siteName, end);
    const book = rows(lastReply())[0].buttons[0] as { data: string };
    await send(postback(lineUserId, book.data));
    await send(postback(lineUserId, skipNoteButton().data));
    const button = bubbles(lastReply())[0]?.buttons.find((b) => b.label === "同一段日期再預約一台") as { data: string; displayText?: string } | undefined;
    if (!button) throw new Error("收據上沒有「同一段日期再預約一台」");
    return button;
  }

  it("按下去沿用這筆預約的日期和廠區，直接列出選車卡片，上面提醒剛預約的車；選了就能再預約一台", async () => {
    await createLift("A-01", "一號車");
    await createLift("A-02", "二號車");
    await createLift("S-01", "南廠一號", "南廠");
    const u1 = await activeUser("U1", "王小明");
    const another = await reserveAndGetAnother("U1", "2026-12-14", "2026-12-16");

    expect(another.displayText).toBe("再預約一台 · 12/14（一）–12/16（三）");
    await send(postback("U1", another.data));

    expect(messagesText(lastReply().slice(0, 1))).toBe("提醒：你在 12/14（一）–12/16（三）已經預約了 北廠 SN-A-01。");
    expect(lastReplyText()).toContain("12/14（一）–12/16（三），共 3 天 北廠可以預約的自走車：1 台");
    expect(rows(lastReply()).map((r) => r.texts[0])).toEqual(["北廠 SN-A-02"]);

    await send(postback("U1", (rows(lastReply())[0].buttons[0] as { data: string }).data));
    await send(postback("U1", skipNoteButton().data));
    expect(lastReplyText()).toContain("預約成功");
    const mine = await rules.queries.myReservations(u1.id, now);
    expect(mine.map((m) => [m.lift.code, m.reservation.startDate, m.reservation.endDate])).toEqual([
      ["A-01", "2026-12-14", "2026-12-16"],
      ["A-02", "2026-12-14", "2026-12-16"],
    ]);
  });

  it("收據上一律有這個按鈕；這段日期這個廠區沒有空車時，回覆沒有空車並提示重新點「預約自走車」改選別的廠區", async () => {
    await createLift("A-01", "一號車");
    await createLift("S-01", "南廠一號", "南廠");
    await activeUser("U1", "王小明");
    const another = await reserveAndGetAnother("U1", "2026-12-14", "2026-12-15");

    await send(postback("U1", another.data));

    expect(lastReply()).toEqual([expect.objectContaining({ type: "text" })]);
    expect(lastReplyText()).toBe("北廠在 12/14（一）–12/15（二）已經沒有空車了。\n要再預約一台，請重新點「預約自走車」改選別的廠區。");
  });
});

describe("我的預約超過一次回覆放得下的筆數", () => {
  it("分頁：每頁 48 筆，最後附「第幾筆、共幾筆」和「下一頁」；按「下一頁」看到其餘的，頁數超過時給最後一頁", async () => {
    const lifts = [];
    for (const code of ["A-01", "A-02", "A-03", "A-04"]) lifts.push(await createLift(code, `${code} 號車`));
    const u1 = await activeUser("U1", "王小明");
    const ctx = { actor: { type: "user" as const, userId: u1.id }, now };
    for (const l of lifts) {
      for (let d = 14; d <= 26; d++) {
        const date = `2026-12-${d}`;
        const r = await rules.commands.reserve(ctx, { liftId: l.id, startDate: date, endDate: date });
        if (!r.ok) throw new Error(r.error.message);
      }
    }

    await send(menu("U1", "my-reservations"));

    expect(lastReply().map((m) => m.type)).toEqual(["flex", "flex", "flex", "flex", "text"]);
    expect(bubbles(lastReply())).toHaveLength(48);
    expect(lastReply().at(-1)).toEqual(expect.objectContaining({ text: "第 1–48 筆，共 52 筆。按下方的「下一頁」看後面的預約。" }));
    const [next] = quickReplies();
    expect(next).toEqual(expect.objectContaining({ type: "postback", label: "下一頁", data: "action=my-reservations&page=2" }));

    await send(postback("U1", (next as { data: string }).data));

    expect(bubbles(lastReply())).toHaveLength(4);
    expect(lastReply().at(-1)).toEqual({ type: "text", text: "第 49–52 筆，共 52 筆。" });

    await send(postback("U1", "action=my-reservations&page=9"));
    expect(lastReply().at(-1)).toEqual({ type: "text", text: "第 49–52 筆，共 52 筆。" });
  });
});

describe("聊天室以「廠區＋出廠序號」稱呼自走車，不附車名、不顯示車號", () => {
  const SITE = "北部廠區";
  const lift = (serialNumber: string, code: string | null, name = "三號車", siteName = SITE) => createLift(code, name, siteName, serialNumber);
  const ctxOf = (userId: number) => ({ actor: { type: "user" as const, userId }, now });

  /** 依序點「報修」→（工務人員再按「未充電回報」）→ 選廠區，回傳選車列表的每一列 */
  async function pickSiteFor(kind: "repair" | "uncharged", lineUserId: string, siteName = SITE) {
    await send(menu(lineUserId, "repair"));
    if (kind === "uncharged") await send(postback(lineUserId, "action=uncharged"));
    const { id } = await site(siteName);
    const siteButton = quickReplies().find((b) => b.type === "postback" && new URLSearchParams(b.data).get("site") === String(id));
    if (!siteButton || siteButton.type !== "postback") throw new Error(`找不到廠區按鈕：${siteName}`);
    await send(postback(lineUserId, siteButton.data));
    return rows(lastReply());
  }

  async function worker(lineUserId: string, name: string) {
    const u = await activeUser(lineUserId, name);
    return (await store.users.update(u.id, { trade: "public_works" }))!;
  }

  async function adminReserve(userId: number, liftId: number, startDate: string, endDate = startDate) {
    const result = await rules.commands.adminReserve(admin, { userId, liftId, startDate, endDate });
    if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
    return result.value;
  }

  it("預約的選車卡片：標題是「北部廠區 19827」、車名小字還在，依出廠序號自然排序（2 在 10 前面），按鈕的 displayText 也用序號；進場檢查中的車不列", async () => {
    await lift("10", "1", "一號車");
    await lift("2", "5", "五號車");
    await lift("1", null, "新車");
    await activeUser("U1", "王小明");

    await pickSite("U1", "2026-12-14", SITE, "2026-12-16");

    const cards = rows(lastReply());
    expect(cards.map((c) => c.texts[0])).toEqual(["北部廠區 2", "北部廠區 10"]);
    expect(cards[0].texts).toContain("五號車");
    expect(cards[0].buttons).toEqual([expect.objectContaining({ label: "預約", displayText: "預約 北部廠區 2 · 12/14–12/16" })]);
  });

  it("按「預約」後問備註、預約成功的收據寫「自走車：19827」（廠區欄保留），不寫車號和車名", async () => {
    await lift("19827", "3");
    await activeUser("U1", "王小明");
    await pickSite("U1", "2026-12-14", SITE);
    const [book] = rows(lastReply())[0].buttons;

    await send(postback("U1", (book as { data: string }).data));
    expect(lastReplyText()).toContain("預約 北部廠區 19827 · 12/14（一）\n要加備註嗎？");

    await send(postback("U1", skipNoteButton().data));
    const [receipt] = bubbles(lastReply());
    expect(lastReply()[0]).toEqual(expect.objectContaining({ altText: "預約成功：12/14（一） 北部廠區 19827" }));
    expect(receipt.texts).toEqual(expect.arrayContaining(["廠區", SITE, "自走車", "19827"]));
    expect(receipt.texts.join("\n")).not.toMatch(/三號車|（3）|\b3\b/);
    expect(receipt.buttons.at(-1)).toEqual(expect.objectContaining({ label: "取消預約", displayText: "取消預約 北部廠區 19827 · 12/14（一）" }));
  });

  it("選車前「你已經預約了…」的提醒用出廠序號", async () => {
    const mine = await lift("19827", "3");
    await lift("20311", "4", "四號車");
    const u1 = await activeUser("U1", "王小明");
    await rules.commands.reserve(ctxOf(u1.id), { liftId: mine.id, startDate: "2026-12-15", endDate: "2026-12-15" });

    await pickSite("U1", "2026-12-14", SITE, "2026-12-16");

    expect(messagesText(lastReply().slice(0, 1))).toBe("提醒：你在 12/15（二）已經預約了 北部廠區 19827。");
  });

  it("我的預約卡片大字是「北部廠區 19827」、車名小字還在；最高管理者修正序號後，修正前建立的預約顯示新的序號", async () => {
    const l = await lift("TEMP-1", "3");
    const u1 = await activeUser("U1", "王小明");
    await rules.commands.reserve(ctxOf(u1.id), { liftId: l.id, startDate: "2026-12-14", endDate: "2026-12-14" });
    const superManager = await store.users.insert({ lineUserId: "U-super", name: "最高管理者", status: "active", role: "super_manager", note: "", createdAt: now });
    const corrected = await rules.commands.correctLiftSerialNumber({ actor: { type: "user", userId: superManager.id }, channel: "platform", now }, l.id, "19827");
    if (!corrected.ok) throw new Error(`setup failed: ${corrected.error.message}`);

    await send(menu("U1", "my-reservations"));

    const [card] = bubbles(lastReply());
    expect(card.texts).toEqual(expect.arrayContaining(["北部廠區 19827", "三號車"]));
    expect(card.texts.join("\n")).not.toContain("TEMP-1");
    expect(card.buttons).toEqual([expect.objectContaining({ label: "取消", displayText: "取消 北部廠區 19827 · 12/14（一）" })]);
  });

  it("確定取消、已取消都寫「北部廠區 19827」，不附車名", async () => {
    const l = await lift("19827", "3");
    const u1 = await activeUser("U1", "王小明");
    await rules.commands.reserve(ctxOf(u1.id), { liftId: l.id, startDate: "2026-12-14", endDate: "2026-12-14" });
    await send(menu("U1", "my-reservations"));
    const [cancel] = bubbles(lastReply())[0].buttons as { data: string }[];

    await send(postback("U1", cancel.data));
    expect(lastReply()).toEqual([expect.objectContaining({ altText: "確定取消 12/14（一） 北部廠區 19827 的預約？" })]);
    const confirmCard = bubbles(lastReply())[0];
    expect(confirmCard.texts).toEqual(expect.arrayContaining(["自走車", "北部廠區 19827"]));
    expect(confirmCard.texts.join("\n")).not.toContain("三號車");

    const [confirm] = confirmCard.buttons as { data: string }[];
    await send(postback("U1", confirm.data));
    expect(lastReplyText()).toBe("已取消預約。\n日期：12/14（一）\n自走車：北部廠區 19827");
  });

  it("確定今天結束、已提早結束都寫「北部廠區 19827」，不附車名", async () => {
    const l = await lift("19827", "3");
    const u1 = await activeUser("U1", "王小明");
    await adminReserve(u1.id, l.id, "2026-12-13", "2026-12-16");
    await send(menu("U1", "my-reservations"));
    const [end] = bubbles(lastReply())[0].buttons as { data: string; displayText: string }[];
    expect(end.displayText).toBe("結束 北部廠區 19827 · 12/13（日）–12/16（三）");

    await send(postback("U1", end.data));
    expect(lastReply()).toEqual([expect.objectContaining({ altText: "確定今天結束 12/13（日）–12/16（三），共 4 天 北部廠區 19827 的預約？" })]);
    const confirmCard = bubbles(lastReply())[0];
    expect(confirmCard.texts).toEqual(expect.arrayContaining(["自走車", "北部廠區 19827"]));
    expect(confirmCard.texts.join("\n")).not.toContain("三號車");

    const [confirm] = confirmCard.buttons as { data: string }[];
    await send(postback("U1", confirm.data));
    expect(lastReplyText()).toContain("今天 12/13（日）是最後一天，照常使用 北部廠區 19827。");
    expect(lastReplyText()).not.toContain("三號車");
  });

  it("舊按鈕的預約已被改派時，說明「已被管理者改派到 南部廠區 20311」", async () => {
    const l = await lift("19827", "3");
    const other = await lift("20311", "5", "南廠五號", "南部廠區");
    const u1 = await activeUser("U1", "王小明");
    const r = await rules.commands.reserve(ctxOf(u1.id), { liftId: l.id, startDate: "2026-12-14", endDate: "2026-12-14" });
    if (!r.ok) throw new Error("setup failed");
    await send(menu("U1", "my-reservations"));
    const [cancel] = bubbles(lastReply())[0].buttons as { data: string }[];
    const moved = await rules.commands.reassignReservation(admin, r.value.id, other.id);
    if (!moved.ok) throw new Error("setup failed");

    await send(postback("U1", cancel.data));

    expect(lastReplyText()).toContain("已被管理者改派到 南部廠區 20311，");
  });

  it("報修：選車卡片依出廠序號排列、displayText、描述提示和收據都用序號；進場檢查中的車不列", async () => {
    await lift("19827", "3");
    await lift("2", "9", "九號車");
    await lift("1", null, "新車");
    await activeUser("U1", "王小明");

    const cards = await pickSiteFor("repair", "U1");
    expect(cards.map((c) => c.texts[0])).toEqual(["北部廠區 2", "北部廠區 19827"]);
    expect(cards[1].texts).toContain("三號車");
    expect(cards[1].buttons).toEqual([expect.objectContaining({ label: "報修", displayText: "報修 北部廠區 19827" })]);

    await send(postback("U1", (cards[1].buttons[0] as { data: string }).data));
    expect(lastReplyText()).toContain("報修 北部廠區 19827\n請直接回覆一則文字訊息");

    await send(text("U1", "煞車沒反應"));
    expect(lastReply()).toEqual([expect.objectContaining({ altText: "報修已送出：北部廠區 19827" })]);
    const receipt = bubbles(lastReply())[0];
    expect(receipt.texts).toEqual(expect.arrayContaining(["廠區", SITE, "自走車", "19827"]));
    expect(receipt.texts.join("\n")).not.toContain("三號車");
  });

  it("未充電回報：選車卡片依出廠序號排列、displayText、確認卡和已記錄都用序號；進場檢查中的車不列", async () => {
    const l = await lift("19827", "3");
    await lift("2", "9", "九號車");
    await lift("1", null, "新車");
    const ming = await activeUser("U2", "王小明");
    await worker("U1", "陳工務");
    await adminReserve(ming.id, l.id, "2026-12-12");

    const cards = await pickSiteFor("uncharged", "U1");
    expect(cards.map((c) => c.texts[0])).toEqual(["北部廠區 2", "北部廠區 19827"]);
    expect(cards[1].buttons).toEqual([expect.objectContaining({ label: "未充電", displayText: "未充電 北部廠區 19827" })]);

    await send(postback("U1", (cards[1].buttons[0] as { data: string }).data));
    expect(lastReply()).toEqual([expect.objectContaining({ altText: "確認未充電回報：12/12 使用的 北部廠區 19827（王小明）" })]);
    const card = bubbles(lastReply())[0];
    expect(card.texts).toEqual(expect.arrayContaining(["自走車", "北部廠區 19827"]));
    expect(card.texts.join("\n")).not.toContain("三號車");

    const confirm = card.buttons.find((b) => b.label === "確認") as { data: string };
    await send(postback("U1", confirm.data));
    expect(lastReplyText()).toBe("已記錄。\n12/12（六）使用的 北部廠區 19827 未充電，已記給 王小明。");
  });

  it("未充電回報「要記給誰？」用序號，不附車名", async () => {
    const l = await lift("19827", "3");
    const ming = await activeUser("U2", "王小明");
    const hua = await activeUser("U4", "李小華");
    await worker("U1", "陳工務");
    await adminReserve(hua.id, l.id, "2026-12-12");
    await adminReserve(ming.id, l.id, "2026-12-13");

    const cards = await pickSiteFor("uncharged", "U1");
    await send(postback("U1", (cards[0].buttons[0] as { data: string }).data));

    expect(lastReply()).toEqual([expect.objectContaining({ altText: expect.stringMatching(/^未充電回報：北部廠區 19827 要記給誰？/) })]);
    const card = bubbles(lastReply())[0];
    expect(card.texts).toEqual(expect.arrayContaining(["自走車", "北部廠區 19827"]));
    expect(card.texts.join("\n")).not.toContain("三號車");
  });
});

describe("推播以「廠區＋出廠序號」稱呼自走車，不附車名（#263）", () => {
  const NORTH = "北部廠區";
  const SOUTH = "南部廠區";
  const lift = (serialNumber: string, code: string | null, name = "三號車", siteName = NORTH) => createLift(code, name, siteName, serialNumber);
  const pushes = () => client.sent.filter((s) => s.kind === "push");
  const ctxOf = (userId: number) => ({ actor: { type: "user" as const, userId }, now });

  async function reserveAs(userId: number, liftId: number, startDate: string, endDate = startDate) {
    const result = await rules.commands.reserve(ctxOf(userId), { liftId, startDate, endDate });
    if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
    return result.value;
  }

  async function deliver<T>(result: { ok: true; value: T; notifications: Parameters<LineAdapter["deliverNotifications"]>[0] } | { ok: false; error: { message: string } }) {
    if (!result.ok) throw new Error(`setup failed: ${result.error.message}`);
    await line.deliverNotifications(result.notifications);
    return pushes();
  }

  it("管理者補登：通知預覽和「自走車：」欄寫出廠序號（廠區欄保留），不寫車號和車名", async () => {
    const l = await lift("19827", "3");
    const ming = await activeUser("U1", "王小明");

    const [push] = await deliver(await rules.commands.adminReserve(admin, { userId: ming.id, liftId: l.id, startDate: "2026-12-14", endDate: "2026-12-14" }));

    expect(push.messages[0]).toEqual(expect.objectContaining({ altText: "管理者已幫你預約 12/14（一）：北部廠區 19827" }));
    const texts = bubbles(push.messages)[0].texts;
    expect(texts).toEqual(expect.arrayContaining(["廠區", NORTH, "自走車", "19827"]));
    expect(texts.join("\n")).not.toMatch(/三號車|（3）/);
  });

  it("管理者取消：推播寫「北部廠區 19827」，不附車名", async () => {
    const l = await lift("19827", "3");
    const ming = await activeUser("U1", "王小明");
    const r = await reserveAs(ming.id, l.id, "2026-12-14");

    const [push] = await deliver(await rules.commands.adminCancelReservation(admin, r.id));

    expect(push.messages[0]).toEqual(expect.objectContaining({ altText: "管理者已取消你 12/14（一）的預約（北部廠區 19827）" }));
    const texts = bubbles(push.messages)[0].texts;
    expect(texts).toEqual(expect.arrayContaining(["自走車", "北部廠區 19827"]));
    expect(texts.join("\n")).not.toMatch(/三號車|（3）/);
  });

  it("改派：推播寫「原廠區 原序號 → 新廠區 新序號」，「新的車」仍是車名；跨廠區改派其中幾天也一樣", async () => {
    const from = await lift("19827", "3");
    const to = await lift("20311", "5", "南廠五號", SOUTH);
    const ming = await activeUser("U1", "王小明");
    const r = await reserveAs(ming.id, from.id, "2026-12-14", "2026-12-16");

    const [push] = await deliver(await rules.commands.reassignReservation(admin, r.id, to.id, { from: "2026-12-15", to: "2026-12-16" }));

    expect(push.messages[0]).toEqual(
      expect.objectContaining({ altText: "管理者已改派你 12/15（二）–12/16（三），共 2 天的預約：北部廠區 19827 → 南部廠區 20311" }),
    );
    const texts = bubbles(push.messages)[0].texts;
    expect(texts).toEqual(expect.arrayContaining(["改派", "北部廠區 19827 → 南部廠區 20311", "新的車", "南廠五號"]));
    expect(texts.join("\n")).not.toMatch(/三號車|（3）|（5）/);
  });

  it("同廠區改派：「北部廠區 19827 → 北部廠區 20311」", async () => {
    const from = await lift("19827", "3");
    const to = await lift("20311", "5", "五號車");
    const ming = await activeUser("U1", "王小明");
    const r = await reserveAs(ming.id, from.id, "2026-12-14");

    const [push] = await deliver(await rules.commands.reassignReservation(admin, r.id, to.id));

    expect(push.messages[0]).toEqual(expect.objectContaining({ altText: "管理者已改派你 12/14（一）的預約：北部廠區 19827 → 北部廠區 20311" }));
  });

  it("推播用車子現在的序號：最高管理者修正序號後，修正前建立的預約被改派時，原車顯示新的序號", async () => {
    const from = await lift("TEMP-1", "3");
    const to = await lift("20311", "5", "南廠五號", SOUTH);
    const ming = await activeUser("U1", "王小明");
    const r = await reserveAs(ming.id, from.id, "2026-12-14");
    const superManager = await store.users.insert({ lineUserId: "U-super", name: "最高管理者", status: "active", role: "super_manager", note: "", createdAt: now });
    const corrected = await rules.commands.correctLiftSerialNumber({ actor: { type: "user", userId: superManager.id }, channel: "platform", now }, from.id, "19827");
    if (!corrected.ok) throw new Error(`setup failed: ${corrected.error.message}`);

    const [push] = await deliver(await rules.commands.reassignReservation(admin, r.id, to.id));

    expect(push.messages[0]).toEqual(expect.objectContaining({ altText: "管理者已改派你 12/14（一）的預約：北部廠區 19827 → 南部廠區 20311" }));
    expect(JSON.stringify(push)).not.toContain("TEMP-1");
  });

  it.each([
    ["維修中", "maintenance", "進廠維修"],
    ["除役", "retired", "已除役"],
  ] as const)("車子設成%s連帶取消預約時，推播用出廠序號稱呼那台車，不附車名", async (_, status, reason) => {
    const l = await lift("19827", "3");
    const ming = await activeUser("U1", "王小明");
    await reserveAs(ming.id, l.id, "2026-12-14");

    const [push] = await deliver(await rules.commands.setLiftStatus(admin, l.id, status));

    expect(push.messages[0]).toEqual(expect.objectContaining({ altText: `你預約的自走車 北部廠區 19827 ${reason}，12/14（一）的預約已被取消` }));
    const texts = bubbles(push.messages)[0].texts;
    expect(texts).toEqual(expect.arrayContaining(["自走車", "北部廠區 19827"]));
    expect(texts.join("\n")).not.toMatch(/三號車|（3）/);
  });

  it("車子換廠區連帶取消預約時，推播用原廠區和出廠序號稱呼那台車", async () => {
    const l = await lift("19827", "3");
    const south = await site(SOUTH);
    const ming = await activeUser("U1", "王小明");
    await reserveAs(ming.id, l.id, "2026-12-14");

    const [push] = await deliver(await rules.commands.moveLift(admin, l.id, { siteId: south.id, confirmed: true }));

    expect(push.messages[0]).toEqual(expect.objectContaining({ altText: "你預約的自走車 北部廠區 19827 換到別的廠區，12/14（一）的預約已被取消" }));
    const texts = bubbles(push.messages)[0].texts;
    expect(texts).toEqual(expect.arrayContaining(["自走車", "北部廠區 19827"]));
    expect(texts.join("\n")).not.toMatch(/三號車|（3）|南部廠區/);
  });

  it("未充電違規成立、撤銷的推播都用出廠序號稱呼車子，不附車名", async () => {
    const l = await lift("19827", "3");
    const ming = await activeUser("U2", "王小明");
    const worker = await activeUser("U1", "陳工務");
    await store.users.update(worker.id, { trade: "public_works" });
    const reserved = await rules.commands.adminReserve(admin, { userId: ming.id, liftId: l.id, startDate: "2026-12-12", endDate: "2026-12-12" });
    if (!reserved.ok) throw new Error("setup failed");
    client.sent.length = 0;

    const reported = await rules.commands.reportUncharged({ actor: { type: "user", userId: worker.id }, channel: "chat", now }, { liftId: l.id, usageDate: "2026-12-12", userId: ming.id });
    const [recorded] = await deliver(reported);
    if (!reported.ok) throw new Error("setup failed");
    const [, revoked] = await deliver(await rules.commands.revokeUncharged(admin, reported.value.violation.id, { reason: "那天有充電" }));

    expect(recorded.messages[0]).toEqual(expect.objectContaining({ altText: "12/12 使用的 北部廠區 19827 未充電，本月第 1 次" }));
    expect(bubbles(recorded.messages)[0].texts).toEqual(expect.arrayContaining(["12/12 使用的 北部廠區 19827 未充電", "自走車", "北部廠區 19827"]));
    expect(revoked.messages[0]).toEqual(expect.objectContaining({ altText: "12/12 使用的 北部廠區 19827 未充電違規已撤銷，12 月目前 0 次" }));
    expect(bubbles(revoked.messages)[0].texts).toEqual(
      expect.arrayContaining(["12/12 使用的 北部廠區 19827 的未充電違規已撤銷", "自走車", "北部廠區 19827"]),
    );
    expect(JSON.stringify([recorded, revoked])).not.toMatch(/三號車|（3）/);
  });
});
