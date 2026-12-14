"use client";

import {
  CalendarOutlined,
  DisconnectOutlined,
  GlobalOutlined,
  PlusOutlined,
  SendOutlined,
  ToolOutlined,
  UnorderedListOutlined,
  UserAddOutlined,
} from "@ant-design/icons";
import {
  App,
  Avatar,
  Button,
  Calendar,
  Card,
  Empty,
  Flex,
  Grid,
  Input,
  Modal,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import dayjs, { type Dayjs } from "dayjs";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DatePickerAction, LineAction } from "@/line/client";
import type { TranscriptEntry } from "@/line/simulator";
import { formatDateLabel, formatTaipeiTime } from "@/lib/taipei-time";
import type { UserStatus } from "@/reservation/types";
import { BrandMark } from "../../brand-mark";
import { USER_STATUS } from "../../user-status";
import { FlexView } from "./flex-view";
import {
  addIdentityAction,
  followAction,
  postbackAction,
  sendTextAction,
  snapshotAction,
  tapMenuAction,
  unfollowAction,
  type SimIdentity,
  type SimSnapshot,
} from "./actions";

const POLL_MS = 2000;
const LINE_GREEN = "#06c755";

const STATUS: Record<UserStatus | "none", { label: string; color: string }> = {
  none: { label: "尚未加入", color: "default" },
  ...USER_STATUS,
};


function statusOf(identity: SimIdentity) {
  return STATUS[identity.user?.status ?? "none"];
}

function IdentityRow({
  identity,
  selected,
  onSelect,
}: {
  identity: SimIdentity;
  selected: boolean;
  onSelect: () => void;
}) {
  const { token } = theme.useToken();
  const status = statusOf(identity);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      style={{
        all: "unset",
        boxSizing: "border-box",
        width: "100%",
        cursor: "pointer",
        padding: "10px 12px",
        borderRadius: token.borderRadius,
        background: selected ? token.colorPrimaryBg : "transparent",
        outline: selected ? `1px solid ${token.colorPrimaryBorder}` : "none",
      }}
    >
      <Flex align="center" gap={10}>
        <Avatar size={34} style={{ background: selected ? token.colorPrimary : "#94a3b8", flexShrink: 0 }}>
          {(identity.user?.name ?? identity.label).slice(0, 1)}
        </Avatar>
        <Flex vertical style={{ minWidth: 0, flex: 1 }}>
          <Typography.Text strong ellipsis>
            {identity.user?.name ?? identity.label}
          </Typography.Text>
          <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
            {identity.user && identity.user.name !== identity.label && `${identity.label} · `}
            <span style={{ fontFamily: "ui-monospace, Menlo, monospace" }}>{identity.lineUserId.slice(0, 9)}…</span>
          </Typography.Text>
        </Flex>
        <Tag color={status.color} variant="filled" style={{ marginInlineEnd: 0 }}>
          {status.label}
        </Tag>
      </Flex>
    </button>
  );
}

function Bubble({
  entry,
  onAction,
  disabled,
}: {
  entry: TranscriptEntry;
  onAction: (action: LineAction) => void;
  disabled: boolean;
}) {
  if (entry.kind === "follow" || entry.kind === "unfollow") {
    return (
      <Flex justify="center">
        <span
          style={{
            fontSize: 12,
            color: "#475569",
            background: "rgba(255,255,255,0.7)",
            padding: "3px 12px",
            borderRadius: 999,
          }}
        >
          {entry.kind === "follow" ? "已加入好友" : "已封鎖官方帳號"}
          {entry.at && ` · ${formatTaipeiTime(entry.at)}`}
        </span>
      </Flex>
    );
  }
  const mine = entry.from === "user";
  const isPostback = entry.kind === "postback";
  if (entry.message?.type === "flex") {
    return (
      <Flex justify="flex-start" align="flex-start" gap={8}>
        <BrandMark size={30} />
        <Flex vertical gap={3} style={{ minWidth: 0, flex: 1 }}>
          {entry.kind === "push" && (
            <Tag color="purple" variant="filled" style={{ alignSelf: "flex-start", fontSize: 11, lineHeight: "18px" }}>
              推播
            </Tag>
          )}
          <FlexView message={entry.message} onAction={onAction} disabled={disabled} />
        </Flex>
      </Flex>
    );
  }
  return (
    <Flex justify={mine ? "flex-end" : "flex-start"} align="flex-end" gap={8}>
      {!mine && <BrandMark size={30} />}
      <Flex vertical align={mine ? "flex-end" : "flex-start"} gap={3} style={{ maxWidth: "78%" }}>
        {entry.kind === "push" && (
          <Tag color="purple" variant="filled" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: "18px" }}>
            推播
          </Tag>
        )}
        <div
          style={{
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            padding: "8px 12px",
            borderRadius: 16,
            borderBottomRightRadius: mine ? 4 : 16,
            borderBottomLeftRadius: mine ? 16 : 4,
            background: mine ? (isPostback ? "#d1fae5" : "#a7f3c0") : "#ffffff",
            color: "#0f172a",
            boxShadow: "0 1px 2px rgba(15, 23, 42, 0.06)",
            fontSize: 14,
            lineHeight: 1.55,
          }}
        >
          {isPostback && <UnorderedListOutlined style={{ marginRight: 6, color: "#047857" }} />}
          {entry.text}
        </div>
        {entry.at && (
          <Typography.Text type="secondary" style={{ fontSize: 11 }}>
            {formatTaipeiTime(entry.at)}
          </Typography.Text>
        )}
      </Flex>
    </Flex>
  );
}

export function LineSimulator({ initial, initialSelected }: { initial: SimSnapshot; initialSelected: string | null }) {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const screens = Grid.useBreakpoint();
  const isDesktop = screens.lg ?? true;
  const [snapshot, setSnapshot] = useState(initial);
  const [selected, setSelected] = useState<string | null>(initialSelected);
  const [draft, setDraft] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [busy, setBusy] = useState(false);
  // 按下訊息裡的日期選擇器按鈕時打開；範圍來自那個按鈕（和 LINE 一樣）
  const [picker, setPicker] = useState<DatePickerAction | null>(null);
  const [pickedDate, setPickedDate] = useState<Dayjs | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // 給輪詢和非同步回應比對目前身分；切換身分的地方會同步更新，這裡只負責和 state 保持一致
  const selectedRef = useRef(selected);
  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  const current = snapshot.identities.find((i) => i.lineUserId === selected) ?? null;

  const refresh = useCallback(async (lineUserId: string | null) => {
    const next = await snapshotAction(lineUserId);
    // 等待期間切換了身分，就丟掉這次的結果
    if (selectedRef.current === lineUserId) setSnapshot(next);
  }, []);

  // 定期更新，才看得到管理者在後台啟用後送出的推播
  useEffect(() => {
    let inFlight = false;
    const timer = setInterval(async () => {
      if (document.hidden || inFlight) return;
      inFlight = true;
      try {
        await refresh(selectedRef.current);
      } catch {
        // 伺服器重新啟動時暫時連不上，下一輪再試
      } finally {
        inFlight = false;
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [snapshot.transcript.length, selected]);

  const run = async (task: () => Promise<SimSnapshot | void>) => {
    setBusy(true);
    try {
      const next = await task();
      if (next) setSnapshot(next);
    } catch (err) {
      message.error(err instanceof Error ? err.message : "操作失敗");
    } finally {
      setBusy(false);
    }
  };

  const select = (lineUserId: string) => {
    setSelected(lineUserId);
    selectedRef.current = lineUserId;
    void run(() => snapshotAction(lineUserId));
  };

  const addIdentity = () =>
    run(async () => {
      const label = newLabel.trim() || `模擬使用者 ${snapshot.identities.length + 1}`;
      const { lineUserId } = await addIdentityAction(label);
      setNewLabel("");
      setSelected(lineUserId);
      selectedRef.current = lineUserId;
      return snapshotAction(lineUserId);
    });

  const onAction = (action: LineAction) => {
    if (!current) return;
    if (action.type === "uri") {
      window.open(action.uri, "_blank", "noopener");
      return;
    }
    if (action.type === "datetimepicker") {
      setPicker(action);
      setPickedDate(dayjs(action.initial));
      return;
    }
    void run(() => postbackAction(current.lineUserId, action.data, null, action.displayText ?? action.label));
  };

  // 快速回覆只顯示在最後一則訊息上；之後有新的訊息（例如按了按鈕）就收起
  const lastEntry = snapshot.transcript.at(-1);
  const quickReplies = lastEntry?.from === "bot" ? (lastEntry.message?.quickReply?.items ?? []) : [];

  const send = () => {
    if (!current || !draft.trim()) return;
    const text = draft;
    setDraft("");
    void run(() => sendTextAction(current.lineUserId, text));
  };

  const identitiesCard = (
    <Card
      variant="borderless"
      title="模擬使用者"
      style={{ width: isDesktop ? 320 : "100%", flexShrink: 0 }}
      styles={{ body: { padding: 12 } }}
    >
      <Flex gap={8} style={{ marginBottom: 12 }}>
        <Input
          placeholder="顯示用的標籤，例如 測試甲"
          value={newLabel}
          maxLength={50}
          onChange={(e) => setNewLabel(e.target.value)}
          onPressEnter={addIdentity}
        />
        <Button type="primary" icon={<PlusOutlined />} onClick={addIdentity} disabled={busy}>
          新增
        </Button>
      </Flex>
      {snapshot.identities.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="還沒有模擬使用者" />
      ) : (
        <Flex vertical gap={4} style={{ maxHeight: isDesktop ? 520 : 220, overflowY: "auto" }}>
          {snapshot.identities.map((identity) => (
            <IdentityRow
              key={identity.lineUserId}
              identity={identity}
              selected={identity.lineUserId === selected}
              onSelect={() => select(identity.lineUserId)}
            />
          ))}
        </Flex>
      )}
      <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: "12px 4px 0" }}>
        每位模擬使用者有自己的 LINE user ID。事件會經過和真正 webhook 相同的 LINE 轉接層，回覆和推播都送到記錄用的假客戶端。
      </Typography.Paragraph>
    </Card>
  );

  const chat = current ? (
    <Card
      variant="borderless"
      style={{ flex: 1, minWidth: 0, width: isDesktop ? undefined : "100%", overflow: "hidden" }}
      styles={{ body: { padding: 0 } }}
    >
      <Flex
        align="center"
        justify="space-between"
        wrap
        gap={8}
        style={{ padding: "12px 16px", borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <Flex align="center" gap={10} style={{ minWidth: 0 }}>
          <BrandMark size={34} />
          <Flex vertical style={{ minWidth: 0 }}>
            <Typography.Text strong>自走車預約 官方帳號</Typography.Text>
            <Typography.Text type="secondary" ellipsis style={{ fontSize: 12 }}>
              以「{current.label}」的身分 · {statusOf(current).label}
            </Typography.Text>
          </Flex>
        </Flex>
        <Flex gap={8}>
          <Button
            icon={<UserAddOutlined />}
            onClick={() => run(() => followAction(current.lineUserId))}
            disabled={busy}
          >
            加好友
          </Button>
          <Tooltip title="模擬封鎖官方帳號；資料會保留">
            <Button
              icon={<DisconnectOutlined />}
              onClick={() => run(() => unfollowAction(current.lineUserId))}
              disabled={busy}
            >
              封鎖
            </Button>
          </Tooltip>
        </Flex>
      </Flex>

      <div
        ref={scrollRef}
        style={{
          // 讓圖文選單留在畫面內
          height: isDesktop ? "clamp(280px, calc(100vh - 330px), 560px)" : "52vh",
          overflowY: "auto",
          padding: 16,
          background: "linear-gradient(180deg, #e8eef7 0%, #dfe7f3 100%)",
        }}
      >
        {snapshot.transcript.length === 0 ? (
          <Flex vertical align="center" justify="center" gap={8} style={{ height: "100%" }}>
            <Typography.Text type="secondary">還沒有對話</Typography.Text>
            <Button type="primary" icon={<UserAddOutlined />} onClick={() => run(() => followAction(current.lineUserId))}>
              加好友開始
            </Button>
          </Flex>
        ) : (
          <Flex vertical gap={12}>
            {snapshot.transcript.map((entry) => (
              <Bubble key={entry.id} entry={entry} onAction={onAction} disabled={busy} />
            ))}
          </Flex>
        )}
      </div>

      {quickReplies.length > 0 && (
        <Flex
          gap={8}
          aria-label="快速回覆"
          style={{
            padding: "8px 12px",
            overflowX: "auto",
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            background: "#f8fafc",
            scrollbarWidth: "thin",
          }}
        >
          {quickReplies.map((item, i) => (
            <Button
              key={i}
              shape="round"
              size="small"
              icon={item.action.type === "datetimepicker" ? <CalendarOutlined /> : undefined}
              disabled={busy}
              onClick={() => onAction(item.action)}
              style={{ flexShrink: 0, borderColor: LINE_GREEN, color: "#047857" }}
            >
              {item.action.label}
            </Button>
          ))}
        </Flex>
      )}

      <Flex gap={8} style={{ padding: 12, borderTop: `1px solid ${token.colorBorderSecondary}` }}>
        <Input
          placeholder="輸入訊息"
          value={draft}
          maxLength={500}
          onChange={(e) => setDraft(e.target.value)}
          onPressEnter={(e) => {
            // 輸入法選字中按 Enter 不要送出
            if (!e.nativeEvent.isComposing) send();
          }}
        />
        <Button
          type="primary"
          icon={<SendOutlined />}
          onClick={send}
          disabled={busy || !draft.trim()}
          style={{ background: draft.trim() ? LINE_GREEN : undefined }}
        >
          傳送
        </Button>
      </Flex>

      {/* 圖文選單：四格（src/line/rich-menu.ts）；「開啟平台」在新分頁開啟平台首頁 */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", borderTop: `1px solid ${token.colorBorderSecondary}` }}>
        {[
          {
            key: "reserve",
            icon: <CalendarOutlined />,
            label: "預約自走車",
            onClick: () => run(() => tapMenuAction(current.lineUserId, "reserve")),
          },
          {
            key: "my-reservations",
            icon: <UnorderedListOutlined />,
            label: "我的預約",
            onClick: () => run(() => tapMenuAction(current.lineUserId, "my-reservations")),
          },
          {
            key: "repair",
            icon: <ToolOutlined />,
            label: "報修",
            onClick: () => run(() => tapMenuAction(current.lineUserId, "repair")),
          },
          {
            key: "platform",
            icon: <GlobalOutlined />,
            label: "開啟平台",
            onClick: () => window.open("/", "_blank", "noopener"),
          },
        ].map((item, i) => (
          <button
            key={item.key}
            type="button"
            onClick={item.onClick}
            disabled={busy}
            style={{
              all: "unset",
              cursor: busy ? "not-allowed" : "pointer",
              padding: "14px 8px",
              textAlign: "center",
              background: "#f8fafc",
              borderLeft: i % 2 === 1 ? `1px solid ${token.colorBorderSecondary}` : "none",
              borderTop: i >= 2 ? `1px solid ${token.colorBorderSecondary}` : "none",
            }}
          >
            <Flex vertical align="center" gap={4}>
              <span style={{ fontSize: 20, color: token.colorPrimary }}>{item.icon}</span>
              <Typography.Text strong>{item.label}</Typography.Text>
            </Flex>
          </button>
        ))}
      </div>

      <Modal
        title="選擇日期"
        open={picker !== null}
        onCancel={() => setPicker(null)}
        okText="確定"
        cancelText="取消"
        okButtonProps={{ disabled: !pickedDate }}
        width={360}
        onOk={() => {
          if (!picker || !pickedDate) return;
          const date = pickedDate.format("YYYY-MM-DD");
          setPicker(null);
          void run(() => postbackAction(current.lineUserId, picker.data, date, `選擇日期：${formatDateLabel(date)}`));
        }}
      >
        {picker && (
          <>
            <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
              模擬 LINE 的日期選擇器：只能選 {formatDateLabel(picker.min)} 到 {formatDateLabel(picker.max)}。
            </Typography.Paragraph>
            <Calendar
              fullscreen={false}
              value={pickedDate ?? dayjs(picker.initial)}
              onSelect={(d) => setPickedDate(d)}
              disabledDate={(d) => {
                const s = d.format("YYYY-MM-DD");
                return s < picker.min || s > picker.max;
              }}
              validRange={[dayjs(picker.min), dayjs(picker.max)]}
            />
          </>
        )}
      </Modal>
    </Card>
  ) : (
    <Card variant="borderless" style={{ flex: 1, minWidth: 0, width: isDesktop ? undefined : "100%" }}>
      <Empty description="新增或選擇一位模擬使用者，開始模擬 LINE 對話" style={{ padding: "48px 0" }} />
    </Card>
  );

  return (
    <Flex
      vertical
      style={{
        minHeight: "100vh",
        background:
          "radial-gradient(1200px 600px at 10% -10%, #dbeafe 0%, transparent 60%), radial-gradient(900px 500px at 110% 110%, #e0e7ff 0%, transparent 55%), #f5f7fb",
      }}
    >
      <Flex
        align="center"
        justify="space-between"
        style={{
          height: 56,
          padding: isDesktop ? "0 24px" : "0 12px",
          background: "#fff",
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Flex align="center" gap={10}>
          <BrandMark size={30} />
          <Typography.Text strong style={{ fontSize: 15 }}>
            LINE 模擬器
          </Typography.Text>
          <Tag color="gold" variant="filled">
            開發模式
          </Tag>
        </Flex>
        <Link href="/admin/users">前往後台</Link>
      </Flex>
      <Flex
        vertical={!isDesktop}
        gap={16}
        align="flex-start"
        style={{
          boxSizing: "border-box",
          width: "100%",
          maxWidth: 1100,
          margin: "0 auto",
          padding: isDesktop ? "28px 32px" : 12,
        }}
      >
        {identitiesCard}
        {chat}
      </Flex>
    </Flex>
  );
}
