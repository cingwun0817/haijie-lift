import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryStore } from "@/reservation/memory-store";
import { createReservationRules, type ReservationRules } from "@/reservation/rules";
import type { CommandContext } from "@/reservation/types";
import { createLineAdapter, type LineAdapter } from "./adapter";
import { createRecordingLineClient, type RecordingLineClient } from "./client";
import type { WebhookEvent } from "./events";
import { signBody } from "./signature";

const SECRET = "test-channel-secret";
const now = new Date("2026-12-13T09:00:00+08:00");
const admin: CommandContext = { actor: { type: "admin", adminId: 1 }, now };

let rules: ReservationRules;
let client: RecordingLineClient;
let line: LineAdapter;
let tokens = 0;

beforeEach(() => {
  rules = createReservationRules(createMemoryStore());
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
const menu = (userId: string, action: string, date?: string): WebhookEvent => ({
  type: "postback",
  ...base(userId),
  postback: { data: `action=${action}`, ...(date ? { params: { date } } : {}) },
});

/** 最後一則回覆的文字 */
function lastReplyText(): string {
  const replies = client.sent.filter((s) => s.kind === "reply");
  const last = replies.at(-1);
  if (!last) throw new Error("沒有回覆");
  return last.messages.map((m) => m.text).join("\n");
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
});

describe("首次加入", () => {
  it("加好友時，官方帳號請他回覆名字", async () => {
    await send(follow("U1"));

    expect(client.sent).toEqual([
      { kind: "reply", replyToken: expect.any(String), messages: [{ type: "text", text: expect.stringContaining("請回覆你的名字") }] },
    ]);
    expect(await rules.queries.listUsers()).toEqual([]);
  });

  it("回覆名字後建立一位待啟用的使用者，並回覆「已送出，等管理者啟用」", async () => {
    await send(follow("U1"));
    await send(text("U1", "  王小明  "));

    expect(await rules.queries.listUsers()).toEqual([
      expect.objectContaining({ lineUserId: "U1", name: "王小明", status: "pending" }),
    ]);
    expect(lastReplyText()).toContain("王小明");
    expect(lastReplyText()).toContain("已送出，等管理者啟用");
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

    expect(await rules.queries.listUsers()).toEqual([]);
  });

  it("名字太長時說明原因，不建立使用者", async () => {
    await send(text("U1", "名".repeat(51)));

    expect(lastReplyText()).toContain("名字最多 50 個字");
    expect(await rules.queries.listUsers()).toEqual([]);
  });

  it("已經留過名字後再傳文字，不會改名字也不會重複建立", async () => {
    await send(text("U1", "王小明"));
    await send(text("U1", "請問什麼時候可以用"));

    expect(await rules.queries.listUsers()).toEqual([expect.objectContaining({ name: "王小明" })]);
    expect(lastReplyText()).toContain("等管理者啟用");
  });

  it("還沒留名字就點選單，會請他先回覆名字", async () => {
    await send(menu("U1", "reserve"));

    expect(lastReplyText()).toContain("請回覆你的名字");
  });
});

describe("待啟用的使用者", () => {
  it.each([
    ["預約自走車（含日期選擇器的日期）", "reserve", "2026-12-14"],
    ["預約自走車", "reserve", undefined],
    ["我的預約", "my-reservations", undefined],
    ["不認得的選單", "unknown", undefined],
  ])("點「%s」時回覆「尚未啟用」", async (_, action, date) => {
    await send(text("U1", "王小明"));

    await send(menu("U1", action, date));

    expect(lastReplyText()).toContain("尚未啟用");
  });
});

describe("啟用通知", () => {
  it("管理者啟用後，推播「你現在可以預約了」給他本人", async () => {
    await send(text("U1", "王小明"));
    await send(text("U2", "李小華"));
    const user = await rules.queries.findUserByLineUserId("U1");
    const result = await rules.commands.activateUser(admin, user!.id);
    if (!result.ok) throw new Error("setup failed");

    await line.deliverNotifications(result.notifications);

    const pushes = client.sent.filter((s) => s.kind === "push");
    expect(pushes).toEqual([
      { kind: "push", to: "U1", messages: [{ type: "text", text: expect.stringContaining("你現在可以預約了") }] },
    ]);
  });

  it("推播失敗時不丟出錯誤，回報失敗的通知", async () => {
    await send(text("U1", "王小明"));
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

    expect(report).toEqual({ delivered: 0, failed: 1 });
  });

  it("啟用後點選單，不再回覆「尚未啟用」", async () => {
    await send(text("U1", "王小明"));
    const user = await rules.queries.findUserByLineUserId("U1");
    await rules.commands.activateUser(admin, user!.id);

    await send(menu("U1", "my-reservations"));

    expect(lastReplyText()).not.toContain("尚未啟用");
  });
});

describe("封鎖後重新加好友", () => {
  it("依 LINE user ID 接回原本的使用者，不重複建立，也不再要求名字", async () => {
    await send(text("U1", "王小明"));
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
    await send(text("U1", "王小明"));
    const before = client.sent.length;

    await send(unfollow("U1"));

    expect(client.sent).toHaveLength(before);
  });

  it("待啟用期間重新加好友，提醒他還在等管理者啟用", async () => {
    await send(text("U1", "王小明"));

    await send(follow("U1"));

    expect(lastReplyText()).toContain("等管理者啟用");
    expect(await rules.queries.listUsers()).toHaveLength(1);
  });
});
